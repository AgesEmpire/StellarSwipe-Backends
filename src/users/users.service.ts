import {
    Injectable,
    Logger,
    NotFoundException,
    ConflictException,
    UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { User } from './entities/user.entity';
import { UserPreference } from './entities/user-preference.entity';
import { Session } from './entities/session.entity';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdatePreferenceDto } from './dto/update-preference.dto';
import { UpdateLocationDto } from './dto/update-location.dto';
import { IpGeolocationService } from './ip-geolocation.service';
import { restoreOrThrow } from '../common/services/soft-delete.helper';
import { EncryptedColumnTransformer } from '../security/encrypted-column.transformer';
import { normalizeEmailForLookup } from './normalize-email';
import { CacheInvalidationService } from '../cache/cache-invalidation.service';
import { UserInterest } from '../interests/entities/user-interest.entity';
import { UserPhoto } from '../user-photos/entities/user-photo.entity';
import { computeProfileCompletion, ProfileCompletion } from './profile-completion';

export type LocationSource = 'manual' | 'ip';

/** Length of one profile boost; activating again while boosted adds this much. */
export const PROFILE_BOOST_DURATION_MINUTES = 30;

/**
 * Fields a user is allowed to change on their own profile. Anything not
 * listed here (role, isActive, isVerified, permissions, walletAddress,
 * password, internal flags, ...) is ignored on profile updates so request
 * payloads cannot mass-assign protected columns.
 */
const EDITABLE_PROFILE_FIELDS = [
    'username',
    'displayName',
    'email',
    'avatarUrl',
    'bio',
] as const;

type EditableProfileField = (typeof EDITABLE_PROFILE_FIELDS)[number];

/**
 * Unicode normalization policy for user-facing identifiers.
 *
 * Identifiers (username, email) are normalized to Unicode NFC before they are
 * persisted and before they are used in lookups. NFC is the canonical form
 * recommended by the W3C/Unicode standard for interchange, so visually
 * equivalent strings (e.g. "café" composed vs. "cafe\u0301" decomposed) map
 * to a single stored value and cannot bypass uniqueness checks or produce
 * inconsistent lookups. Non-identifier text (displayName, bio, avatarUrl)
 * is left untouched so user-authored content keeps its original form.
 */
const IDENTIFIER_FIELDS = ['username', 'email'] as const;
type IdentifierField = (typeof IDENTIFIER_FIELDS)[number];

/**
 * Normalize a user-facing identifier to NFC. Non-string values are returned
 * unchanged so callers can rely on this being a safe pass-through.
 */
export function normalizeIdentifier<T>(value: T): T {
    if (typeof value !== 'string') {
        return value;
    }
    return value.normalize('NFC') as unknown as T;
}

/** `passwordHash` is only ever set by server code, never from a request body. */
export type CreateUserInput = CreateUserDto & { passwordHash?: string };

const PG_UNIQUE_VIOLATION = '23505';

/** Days a deleted account can be restored before it is permanently removed. */
export const ACCOUNT_DELETION_GRACE_DAYS = 30;

/** Digests of an email to look it up by; the first is the one to store. */
function emailHashes(email: string): string[] {
    return EncryptedColumnTransformer.blindIndexes(normalizeEmailForLookup(email));
}

@Injectable()
export class UsersService {
    private readonly logger = new Logger(UsersService.name);

    constructor(
        @InjectRepository(User)
        private readonly userRepository: Repository<User>,
        @InjectRepository(UserPreference)
        private readonly preferenceRepository: Repository<UserPreference>,
        @InjectRepository(Session)
        private readonly sessionRepository: Repository<Session>,
        private readonly cacheInvalidation: CacheInvalidationService,
        private readonly eventEmitter: EventEmitter2,
        private readonly ipGeolocationService: IpGeolocationService,
    ) { }

    /**
     * Whitelist the editable profile fields from an untrusted payload. Only
     * keys in EDITABLE_PROFILE_FIELDS are copied; everything else is dropped
     * so protected columns can never be mass-assigned.
     */
    private pickEditableProfileFields(
        payload: Record<string, unknown>,
    ): Partial<Pick<User, EditableProfileField>> {
        const sanitized: Partial<Pick<User, EditableProfileField>> = {};
        for (const field of EDITABLE_PROFILE_FIELDS) {
            if (Object.prototype.hasOwnProperty.call(payload, field)) {
                (sanitized as Record<string, unknown>)[field] = payload[field];
            }
        }
        return sanitized;
    }

    /**
     * Apply the NFC normalization policy to identifier fields on a payload
     * before it is persisted. Non-identifier fields are left untouched.
     */
    private normalizeIdentifiers<T extends Record<string, unknown>>(payload: T): T {
        const normalized: Record<string, unknown> = { ...payload };
        for (const field of IDENTIFIER_FIELDS) {
            if (Object.prototype.hasOwnProperty.call(normalized, field)) {
                normalized[field] = normalizeIdentifier(normalized[field]);
            }
        }
        return normalized as T;
    }

    async createUser(createUserDto: CreateUserInput): Promise<User> {
        const { passwordHash, ...profile } = createUserDto;
        const normalizedDto = this.normalizeIdentifiers(
            profile as unknown as Record<string, unknown>,
        ) as unknown as CreateUserDto;

        // An undefined condition would match any user, so skip it for email accounts.
        const existingUser = normalizedDto.walletAddress
            ? await this.userRepository.findOne({
                where: { walletAddress: normalizedDto.walletAddress },
                withDeleted: true,
            })
            : null;

        if (existingUser) {
            if (existingUser.deletedAt) {
                // Restore soft-deleted user
                await this.userRepository.restore(existingUser.id);
                return this.findByWalletAddress(normalizedDto.walletAddress!);
            }
            throw new ConflictException('User with this wallet address already exists');
        }

        const user = this.userRepository.create({
            ...normalizedDto,
            ...(passwordHash && { password: passwordHash }),
            ...(normalizedDto.email && { emailHash: emailHashes(normalizedDto.email)[0] }),
        });
        const savedUser = await this.rejectDuplicates(() => this.userRepository.save(user));

        // Create default preferences for new user
        const preference = this.preferenceRepository.create({
            userId: savedUser.id,
        });
        await this.preferenceRepository.save(preference);

        const created = await this.findById(savedUser.id);
        this.emitSafely('provider.created', created);
        return created;
    }

    /** Turns a violated unique constraint (email or username) into a 409. */
    private async rejectDuplicates<T>(write: () => Promise<T>): Promise<T> {
        try {
            return await write();
        } catch (error) {
            if ((error as { code?: string })?.code === PG_UNIQUE_VIOLATION) {
                throw new ConflictException('Email or username is already in use');
            }
            throw error;
        }
    }

    /**
     * Fire an entity-change event without letting a listener failure (e.g. a
     * search-index refresh error) break the write path that triggered it.
     */
    private emitSafely(event: string, payload: unknown): void {
        try {
            this.eventEmitter.emit(event, payload);
        } catch (error) {
            this.logger.warn(`Failed to emit '${event}' event`, (error as Error).message);
        }
    }

    async findById(id: string): Promise<User> {
        const user = await this.userRepository.findOne({
            where: { id },
            relations: ['preference', 'sessions'],
        });

        if (!user) {
            throw new NotFoundException('User not found');
        }

        return user;
    }

    /**
     * Resolve a user for security-event processing without throwing when the
     * account is missing or soft-deleted. Returns null so callers can handle
     * the absence deterministically and without leaking account existence.
     */
    async findByIdForSecurityEvent(id: string): Promise<User | null> {
        if (!id) {
            return null;
        }

        try {
            return await this.userRepository.findOne({
                where: { id },
                withDeleted: true,
            });
        } catch (error) {
            this.logger.warn(
                'Security-event user lookup failed',
                (error as Error).message,
            );
            return null;
        }
    }

    /**
     * Like findById, but also returns soft-deleted accounts (or null if none
     * exists). Only for authentication, which must decide whether a pending
     * deletion may proceed.
     */
    async findByIdIncludingDeleted(id: string): Promise<User | null> {
        return this.userRepository.findOne({
            where: { id },
            withDeleted: true,
        });
    }

    async findByWalletAddress(walletAddress: string): Promise<User> {
        const user = await this.userRepository.findOne({
            where: { walletAddress },
            relations: ['preference', 'sessions'],
        });

        if (!user) {
            throw new NotFoundException('User not found');
        }

        return user;
    }

    async findByEmail(email: string): Promise<User> {
        const user = await this.userRepository.findOne({
            where: { emailHash: In(emailHashes(email)) },
            relations: ['preference', 'sessions'],
        });

        if (!user) {
            throw new NotFoundException('User not found');
        }

        return user;
    }

    /**
     * Looks up a user together with their password hash, which is excluded
     * from default selects. Returns null rather than throwing so callers can
     * keep credential failures indistinguishable.
     */
    async findByEmailWithPassword(email: string): Promise<User | null> {
        return this.userRepository.findOne({
            where: { emailHash: In(emailHashes(email)) },
            select: {
                id: true,
                email: true,
                username: true,
                displayName: true,
                walletAddress: true,
                isActive: true,
                password: true,
            },
        });
    }

    async updatePassword(userId: string, passwordHash: string): Promise<void> {
        await this.userRepository.update({ id: userId }, { password: passwordHash });
    }

    /** Marks the user's email address as verified (#1721). */
    async markEmailVerified(userId: string): Promise<void> {
        await this.userRepository.update({ id: userId }, { emailVerified: true });
    }

    /**
     * Compare-and-set password write: only replaces the hash if it still
     * equals `expectedHash`, so a background rehash can never overwrite a
     * password that was reset concurrently. Returns whether a row changed.
     */
    async updatePasswordIfUnchanged(
        userId: string,
        expectedHash: string,
        passwordHash: string,
    ): Promise<boolean> {
        const result = await this.userRepository.update(
            { id: userId, password: expectedHash },
            { password: passwordHash },
        );
        return (result.affected ?? 0) > 0;
    }

    async findByUsername(username: string): Promise<User> {
        const user = await this.userRepository.findOne({
            where: { username: normalizeIdentifier(username) },
            relations: ['preference', 'sessions'],
        });

        if (!user) {
            throw new NotFoundException('User not found');
        }

        return user;
    }

    async findOrCreateByWalletAddress(walletAddress: string): Promise<User> {
        try {
            return await this.findByWalletAddress(walletAddress);
        } catch {
            // A soft-deleted account must not be silently recreated or restored by a wallet login.
            const deleted = await this.userRepository.findOne({
                where: { walletAddress },
                withDeleted: true,
            });
            if (deleted?.deletedAt) {
                throw new UnauthorizedException('Account is deactivated');
            }

            // Generate a username from wallet address (first 8 chars)
            const username = `user_${walletAddress.substring(1, 9).toLowerCase()}`;
            return this.createUser({ username, walletAddress });
        }
    }

    /** Update profile fields; `undefined` leaves a field unchanged, `null` clears it. */
    async update(
        userId: string,
        changes: Partial<Pick<User, 'displayName' | 'bio' | 'avatarUrl'>>,
    ): Promise<User> {
        const defined = Object.fromEntries(
            Object.entries(changes).filter(([, value]) => value !== undefined),
        );
        return this.updateProfile(userId, defined);
    }

    /**
     * Update a user's own profile. Only explicitly editable fields are mapped
     * from the request payload; protected columns (role, isActive, isVerified,
     * permissions, walletAddress, password, ...) are ignored so they cannot be
     * mass-assigned through the request body.
     */
    async updateProfile(
        userId: string,
        payload: Record<string, unknown>,
    ): Promise<User> {
        const user = await this.findById(userId);
        const updates = this.pickEditableProfileFields(payload ?? {});

        if (Object.keys(updates).length > 0) {
            const { email } = updates;
            await this.rejectDuplicates(() =>
                this.userRepository.update(
                    { id: user.id },
                    email === undefined
                        ? updates
                        : { ...updates, emailHash: email ? emailHashes(email)[0] : null },
                ),
            );
            await this.cacheInvalidation.invalidateUserPreferences(user.id);
        }

        return this.findById(user.id);
    }

    /**
     * Computed on every call rather than stored, so the score always reflects
     * the current avatar, bio, interests, location and photos.
     */
    async getProfileCompletion(user: User): Promise<ProfileCompletion> {
        const [interestCount, photoCount] = await Promise.all([
            this.userRepository.manager.count(UserInterest, { where: { userId: user.id } }),
            this.userRepository.manager.count(UserPhoto, { where: { userId: user.id } }),
        ]);

        // IP-derived locations are guesses the user never entered, so they don't count.
        return computeProfileCompletion({
            avatar: Boolean(user.avatarUrl?.trim()),
            bio: Boolean(user.bio?.trim()),
            interests: interestCount > 0,
            location: user.locationSource === 'manual' && Boolean(user.location),
            photos: photoCount > 0,
        });
    }

    async updatePreferences(
        walletAddress: string,
        updatePreferenceDto: UpdatePreferenceDto,
    ): Promise<UserPreference> {
        const user = await this.findByWalletAddress(walletAddress);

        let result: UserPreference;
        if (!user.preference) {
            const preference = this.preferenceRepository.create({
                userId: user.id,
                ...updatePreferenceDto,
            });
            result = await this.preferenceRepository.save(preference);
        } else {
            await this.preferenceRepository.update(user.preference.id, updatePreferenceDto);
            const updatedPreference = await this.preferenceRepository.findOne({
                where: { id: user.preference.id },
            });
            if (!updatedPreference) {
                throw new NotFoundException('Preference not found');
            }
            result = updatedPreference;
        }

        // Write-through invalidation: evict stale user profile cache
        await this.cacheInvalidation.invalidateUserPreferences(user.id);
        return result;
    }

    async getPreferences(walletAddress: string): Promise<UserPreference> {
        const user = await this.findByWalletAddress(walletAddress);

        if (!user.preference) {
            throw new NotFoundException('User preferences not found');
        }

        return user.preference;
    }

    async updateLastLogin(walletAddress: string): Promise<void> {
        const user = await this.findByWalletAddress(walletAddress);
        await this.userRepository.update(user.id, { lastLoginAt: new Date() });
    }

    /**
     * Starts a profile boost, or extends the running one by the boost duration.
     * Done in a single UPDATE so concurrent activations each add their full
     * window instead of overwriting one another.
     */
    async activateBoost(userId: string): Promise<Date> {
        const result = await this.userRepository
            .createQueryBuilder()
            .update(User)
            .set({
                boostedUntil: () =>
                    `GREATEST(COALESCE("boosted_until", now()), now()) + interval '${PROFILE_BOOST_DURATION_MINUTES} minutes'`,
            })
            .where('id = :userId', { userId })
            .andWhere('"deletedAt" IS NULL')
            .returning('"boosted_until"')
            .execute();

        const row = result.raw[0] as { boosted_until: Date } | undefined;
        if (!row) {
            throw new NotFoundException('User not found');
        }
        return row.boosted_until;
    }

    /**
     * Soft-delete a user account: sets `deletedAt`, revokes all sessions and
     * keeps the row. Soft-deleted users are excluded from default queries, so
     * login and JWT validation reject them afterwards.
     */
    async softDelete(userId: string): Promise<void> {
        await this.findById(userId);
        await this.userRepository.softDelete(userId);
        await this.sessionRepository.update({ userId }, { isActive: false });
        await this.cacheInvalidation.invalidateUserPreferences(userId);
    }

    /** Routes through the grace-period flow so no soft-delete is left unscheduled. */
    async softDeleteByWalletAddress(walletAddress: string): Promise<void> {
        const user = await this.findByWalletAddress(walletAddress);
        await this.requestAccountDeletion(user.id);
    }

    /** Reactivate a soft-deleted account (admin action). */
    async restore(userId: string): Promise<void> {
        await restoreOrThrow(this.userRepository, userId, 'User not found');
    }

    /**
     * Soft-delete the caller's account and schedule permanent removal after the
     * grace period. Both columns are written in one UPDATE so the account can
     * never be soft-deleted without a scheduled removal date.
     */
    async requestAccountDeletion(userId: string): Promise<Date> {
        const user = await this.findById(userId);
        const now = new Date();
        const scheduledDeletionAt = new Date(
            now.getTime() + ACCOUNT_DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000,
        );

        await this.userRepository.update(
            { id: user.id },
            { deletedAt: now, scheduledDeletionAt },
        );
        await this.cacheInvalidation.invalidateUserPreferences(user.id);
        return scheduledDeletionAt;
    }

    /** Cancel a pending account deletion while still inside the grace period. */
    async restoreAccount(userId: string): Promise<void> {
        const user = await this.userRepository.findOne({
            where: { id: userId },
            withDeleted: true,
        });
        if (!user) {
            throw new NotFoundException('User not found');
        }
        if (!user.deletedAt) {
            throw new ConflictException('Account is not scheduled for deletion');
        }
        if (!user.scheduledDeletionAt || user.scheduledDeletionAt <= new Date()) {
            throw new ConflictException('Account deletion grace period has expired');
        }

        const result = await this.userRepository
            .createQueryBuilder()
            .update(User)
            .set({ deletedAt: null, scheduledDeletionAt: null })
            .where('id = :id', { id: user.id })
            .andWhere('"deletedAt" IS NOT NULL')
            .execute();
        if (!result.affected) {
            throw new ConflictException('Account deletion grace period has expired');
        }
        await this.cacheInvalidation.invalidateUserPreferences(user.id);
    }

    async createSession(
        walletAddress: string,
        token: string,
        expiresAt: Date,
        deviceInfo?: string,
        ipAddress?: string,
    ): Promise<Session> {
        const user = await this.findByWalletAddress(walletAddress);

        const session = this.sessionRepository.create({
            userId: user.id,
            token,
            expiresAt,
            deviceInfo,
            ipAddress,
            lastActivityAt: new Date(),
        });

        return this.sessionRepository.save(session);
    }

    async findSessionByToken(token: string): Promise<Session | null> {
        return this.sessionRepository.findOne({
            where: { token, isActive: true },
            relations: ['user'],
        });
    }

    async invalidateSession(token: string): Promise<void> {
        await this.sessionRepository.update({ token }, { isActive: false });
    }

    async invalidateAllUserSessions(walletAddress: string): Promise<void> {
        const user = await this.findByWalletAddress(walletAddress);
        await this.sessionRepository.update({ userId: user.id }, { isActive: false });
    }

    async updateSessionActivity(token: string): Promise<void> {
        await this.sessionRepository.update(
            { token },
            { lastActivityAt: new Date() },
        );
    }

    /**
     * Called after successful authentication. If the user has no manual
     * location set, attempt to derive an approximate location from their IP.
     */
    async handleLogin(userId: string, ipAddress?: string): Promise<User | null> {
        const user = await this.findByIdForSecurityEvent(userId);
        if (!user) {
            return null;
        }

        if (user.locationSource === 'manual' || user.location) {
            return user;
        }

        if (!ipAddress) {
            return user;
        }

        try {
            const geo = await this.ipGeolocationService.lookup(ipAddress);
            if (!geo) {
                return user;
            }

            user.location = geo;
            user.locationSource = 'ip';
            return this.userRepository.save(user);
        } catch (error) {
            this.logger.warn(
                `IP geolocation failed for user ${userId}: ${(error as Error).message}`,
            );
            return user;
        }
    }

    /**
     * Manual location updates always override any IP-derived location.
     */
    async updateLocation(
        userId: string,
        dto: UpdateLocationDto,
    ): Promise<User | null> {
        const user = await this.findByIdForSecurityEvent(userId);
        if (!user) {
            return null;
        }

        user.location = {
            latitude: dto.latitude,
            longitude: dto.longitude,
            city: dto.city,
            country: dto.country,
        };
        user.locationSource = 'manual';

        return this.userRepository.save(user);
    }

    /**
     * Resolve the location used for discovery filtering, preferring a manual
     * location and falling back to the IP-derived location.
     */
    resolveDiscoveryLocation(user: User): User['location'] | null {
        if (!user) {
            return null;
        }
        if (user.locationSource === 'manual' && user.location) {
            return user.location;
        }
        return user.location ?? null;
    }
}
