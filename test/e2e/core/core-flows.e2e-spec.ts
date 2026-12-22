import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  DEV_USER_PASSWORD,
  devUserEmail,
  seedId,
} from 'src/database/seeds/dev-data.seed';
import { createCoreFlowsApp } from './core-flows.app';

// Imports files missing from the repository; auditing itself is stubbed.
jest.mock('src/audit-log/audit.service', () => ({
  AuditService: class AuditService {},
}));

// Does not compile at the moment; the service built on it is stubbed anyway.
jest.mock('src/cache/cache-invalidation.service', () => ({
  CacheInvalidationService: class CacheInvalidationService {},
}));

// Pulls in jsdom, whose ES module dependencies Jest cannot load.
jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { sanitize: (value: string) => value },
}));

const PASSWORD = 'Sup3rSecret!';

interface Account {
  id: string;
  email: string;
  token: string;
}

describe('Core user flows (E2E)', () => {
  let app: INestApplication;
  let alice: Account;
  let bob: Account;
  let carol: Account;
  let matchId: string;

  const api = () => request(app.getHttpServer());
  const bearer = (account: Account) => `Bearer ${account.token}`;

  const signUp = async (name: string): Promise<Account> => {
    const email = `${name}@example.com`;
    const registered = await api()
      .post('/auth/register')
      .send({ email, password: PASSWORD, name, username: name })
      .expect(201);
    const login = await api()
      .post('/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    return { id: registered.body.id, email, token: login.body.accessToken };
  };

  const swipe = (from: Account, targetId: string, direction: string) =>
    api()
      .post('/swipes')
      .set('Authorization', bearer(from))
      .send({ targetId, direction });

  beforeAll(async () => {
    app = await createCoreFlowsApp();
    alice = await signUp('alice');
    bob = await signUp('bob');
    carol = await signUp('carol');
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('registration', () => {
    it('returns the new profile without credentials', async () => {
      const { body } = await api()
        .post('/auth/register')
        .send({ email: 'dave@example.com', password: PASSWORD, name: 'Dave' })
        .expect(201);

      expect(body).toMatchObject({ email: 'dave@example.com', name: 'Dave' });
      expect(JSON.stringify(body)).not.toMatch(/password/i);
    });

    it('rejects an email that is already registered', async () => {
      await api()
        .post('/auth/register')
        .send({
          email: 'ALICE@example.com',
          password: PASSWORD,
          name: 'Impostor',
        })
        .expect(409);
    });

    it('rejects an invalid payload', async () => {
      await api()
        .post('/auth/register')
        .send({ email: 'not-an-email', password: 'short', name: '' })
        .expect(400);
    });
  });

  describe('login', () => {
    it('issues tokens to a fixture user', async () => {
      const { body } = await api()
        .post('/auth/login')
        .send({ email: devUserEmail(0), password: DEV_USER_PASSWORD })
        .expect(200);

      expect(body.accessToken).toEqual(expect.any(String));
      expect(body.refreshToken).toEqual(expect.any(String));
    });

    it('rejects a wrong password and an unknown email', async () => {
      await api()
        .post('/auth/login')
        .send({ email: alice.email, password: 'wrong-password' })
        .expect(401);
      await api()
        .post('/auth/login')
        .send({ email: 'nobody@example.com', password: PASSWORD })
        .expect(401);
    });

    it('protects private routes', async () => {
      await api().get('/users/me').expect(401);
      await api()
        .get('/matches')
        .set('Authorization', 'Bearer invalid')
        .expect(401);
    });
  });

  describe('profile update', () => {
    it('persists the changed fields', async () => {
      const changes = {
        name: 'Alice Doe',
        bio: 'Trader and hiker',
        avatarUrl: 'https://example.com/alice.png',
      };
      await api()
        .patch('/users/me')
        .set('Authorization', bearer(alice))
        .send(changes)
        .expect(200);

      const { body } = await api()
        .get('/users/me')
        .set('Authorization', bearer(alice))
        .expect(200);
      expect(body).toMatchObject({
        id: alice.id,
        email: alice.email,
        ...changes,
      });
    });

    it('rejects invalid fields', async () => {
      await api()
        .patch('/users/me')
        .set('Authorization', bearer(alice))
        .send({ avatarUrl: 'javascript:alert(1)' })
        .expect(400);
    });
  });

  describe('swipe and match', () => {
    it('does not match on a one-sided like', async () => {
      const { body } = await swipe(alice, bob.id, 'like').expect(201);
      expect(body).toMatchObject({ matched: false, matchId: null });
    });

    it('matches once the like is mutual', async () => {
      const { body } = await swipe(bob, alice.id, 'like').expect(201);
      expect(body).toMatchObject({
        matched: true,
        matchId: expect.any(String),
      });
      matchId = body.matchId;
    });

    it('does not match when one side dislikes', async () => {
      await swipe(alice, carol.id, 'like').expect(201);
      const { body } = await swipe(carol, alice.id, 'dislike').expect(201);
      expect(body.matched).toBe(false);
    });

    it('rejects repeated, self and unknown-user swipes', async () => {
      await swipe(alice, bob.id, 'like').expect(409);
      await swipe(alice, alice.id, 'like').expect(400);
      await swipe(alice, seedId('nobody'), 'like').expect(404);
    });

    it('shows the match to both participants only', async () => {
      const { body } = await api()
        .get('/matches')
        .set('Authorization', bearer(alice))
        .expect(200);
      expect(body).toHaveLength(1);
      expect(body[0]).toMatchObject({
        id: matchId,
        matchedUser: { id: bob.id },
      });

      await api()
        .get(`/matches/${matchId}`)
        .set('Authorization', bearer(bob))
        .expect(200);
      await api()
        .get(`/matches/${matchId}`)
        .set('Authorization', bearer(carol))
        .expect(404);
    });
  });

  describe('chat', () => {
    const messages = () => `/chat/${matchId}/messages`;

    it('delivers messages between matched users, newest first', async () => {
      await api()
        .post(messages())
        .set('Authorization', bearer(alice))
        .send({ content: 'Hi Bob!' })
        .expect(201);
      await api()
        .post(messages())
        .set('Authorization', bearer(bob))
        .send({ content: 'Hi Alice!' })
        .expect(201);

      const { body } = await api()
        .get(messages())
        .set('Authorization', bearer(alice))
        .expect(200);
      expect(body.data).toEqual([
        expect.objectContaining({ senderId: bob.id, content: 'Hi Alice!' }),
        expect.objectContaining({ senderId: alice.id, content: 'Hi Bob!' }),
      ]);
    });

    it('rejects outsiders and empty messages', async () => {
      await api()
        .get(messages())
        .set('Authorization', bearer(carol))
        .expect(403);
      await api()
        .post(messages())
        .set('Authorization', bearer(carol))
        .send({ content: 'Hello?' })
        .expect(403);
      await api()
        .post(messages())
        .set('Authorization', bearer(alice))
        .send({ content: '   ' })
        .expect(400);
    });
  });
});
