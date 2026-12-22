# Database Seeds

```bash
npm run seed
```

Needs the `DATABASE_*` variables and `ENCRYPTION_KEY` (min. 32 characters, the same key the app uses).

- `InitialRolesSeed` inserts the standard roles. It is skipped outside production if the `roles` table does not exist.
- `DevDataSeed` inserts 60 fake users with preferences, discovery profiles (interests), swipes, matches and messages. It never runs when `NODE_ENV` is `production` or `mainnet`.

Log in as `seed.user1@example.com` … `seed.user60@example.com` with the password `Password123!`.

Row IDs are derived from fixed keys and existing rows are left alone, so the command can be run repeatedly.

If the database has no `users` table, the seeder creates the tables it needs from the entities. Prefer running the migrations first: they will not apply on top of tables created this way.
