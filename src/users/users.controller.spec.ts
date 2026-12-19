import { UnauthorizedException } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

describe('UsersController profile endpoints', () => {
  let controller: UsersController;
  let usersService: {
    findById: jest.Mock;
    updateProfile: jest.Mock;
  };

  const user = {
    id: 'user-123',
    username: 'ada',
    email: 'ada@example.com',
    password: 'hash',
    displayName: 'Ada Lovelace',
    bio: 'Mathematician',
    avatarUrl: 'https://example.com/ada.png',
    sessions: [{ token: 'session-token' }],
    preference: { id: 'pref-1' },
  };

  beforeEach(() => {
    usersService = {
      findById: jest.fn(),
      updateProfile: jest.fn(),
    };
    controller = new UsersController(usersService as unknown as UsersService);
  });

  it('GET /users/me returns the authenticated user profile without secrets', async () => {
    usersService.findById.mockResolvedValue(user);

    const result = await controller.getMe({ user: { id: 'user-123' } } as any);

    expect(usersService.findById).toHaveBeenCalledWith('user-123');
    expect(result).toMatchObject({
      id: 'user-123',
      username: 'ada',
      email: 'ada@example.com',
      displayName: 'Ada Lovelace',
      name: 'Ada Lovelace',
      bio: 'Mathematician',
      avatarUrl: 'https://example.com/ada.png',
    });
    expect(result).not.toHaveProperty('password');
    expect(result).not.toHaveProperty('sessions');
    expect(result).not.toHaveProperty('preference');
  });

  it('accepts a JWT payload carrying userId as the authenticated principal', async () => {
    usersService.findById.mockResolvedValue(user);

    await controller.getMe({ user: { userId: 'user-123' } } as any);

    expect(usersService.findById).toHaveBeenCalledWith('user-123');
  });

  it('rejects profile reads without an authenticated user', async () => {
    await expect(controller.getMe({} as any)).rejects.toThrow(UnauthorizedException);
    await expect(controller.getMe({} as any)).rejects.toThrow('Authentication required');
    expect(usersService.findById).not.toHaveBeenCalled();
  });

  it('PATCH /users/me updates the profile and returns sanitized fields', async () => {
    const updated = {
      ...user,
      displayName: 'Ada King',
      bio: 'Updated bio',
      avatarUrl: 'https://example.com/ada2.png',
    };
    usersService.updateProfile.mockResolvedValue(updated);

    const result = await controller.updateMe(
      { user: { id: 'user-123' } } as any,
      {
        name: 'Ada King',
        bio: 'Updated bio',
        avatarUrl: 'https://example.com/ada2.png',
      },
    );

    expect(usersService.updateProfile).toHaveBeenCalledWith('user-123', {
      name: 'Ada King',
      bio: 'Updated bio',
      avatarUrl: 'https://example.com/ada2.png',
    });
    expect(result).toMatchObject({
      displayName: 'Ada King',
      name: 'Ada King',
      bio: 'Updated bio',
      avatarUrl: 'https://example.com/ada2.png',
    });
    expect(result).not.toHaveProperty('password');
    expect(result).not.toHaveProperty('sessions');
  });

  it('rejects profile updates without an authenticated user', async () => {
    await expect(controller.updateMe({} as any, { bio: 'x' })).rejects.toThrow(
      UnauthorizedException,
    );
    expect(usersService.updateProfile).not.toHaveBeenCalled();
  });
});
