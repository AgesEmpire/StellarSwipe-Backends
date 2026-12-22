import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { App, cert, deleteApp, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';

const FCM_APP_NAME = 'stellarswipe-push';

export interface PushPayload {
  title: string;
  body: string;
  data: Record<string, string>;
}

/** Thin wrapper over the Firebase Admin SDK. Disabled when credentials are not configured. */
@Injectable()
export class FcmService implements OnModuleDestroy {
  private readonly logger = new Logger(FcmService.name);
  private readonly app: App | null;

  constructor(configService: ConfigService) {
    const projectId = configService.get<string>('FIREBASE_PROJECT_ID');
    const clientEmail = configService.get<string>('FIREBASE_CLIENT_EMAIL');
    // Env files store the PEM on one line with escaped newlines.
    const privateKey = configService
      .get<string>('FIREBASE_PRIVATE_KEY')
      ?.replace(/\\n/g, '\n');

    if (!projectId || !clientEmail || !privateKey) {
      this.logger.warn(
        'FIREBASE_* credentials are not set; push notifications are disabled',
      );
      this.app = null;
      return;
    }
    this.app = initializeApp(
      { credential: cert({ projectId, clientEmail, privateKey }) },
      FCM_APP_NAME,
    );
  }

  get enabled(): boolean {
    return this.app !== null;
  }

  async send(token: string, { title, body, data }: PushPayload): Promise<void> {
    await getMessaging(this.app).send({
      token,
      notification: { title, body },
      data,
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.app) {
      await deleteApp(this.app);
    }
  }
}

/** Whether FCM rejected the token itself, meaning it will never work again. */
export function isInvalidTokenError(error: unknown): boolean {
  const { code, message } = (error ?? {}) as {
    code?: string;
    message?: string;
  };
  return (
    code === 'messaging/registration-token-not-registered' ||
    code === 'messaging/invalid-registration-token' ||
    // Also raised for malformed payloads, which must not cost the user their token.
    (code === 'messaging/invalid-argument' &&
      /registration token/i.test(message ?? ''))
  );
}
