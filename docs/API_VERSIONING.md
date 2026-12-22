# API Versioning Guide

## Overview

StellarSwipe API uses **URI-based versioning** as the only routing strategy. NestJS `VersioningType.URI` is enabled globally in `main.ts`.

## Version Detection

### URI-based (Recommended)
```
GET /v1/signals
GET /v2/signals   # once a v2 handler exists
```

Every route is served under `/v1` by default (`defaultVersion: '1'`). Requests without a
version, or with an unknown one, return 404. The Swagger UI itself stays at `/api/docs`.

## Version Negotiation Headers

`VersionResolverMiddleware` sets these on **every** response, not just deprecated ones, so clients can negotiate/introspect without consulting this document:

```
X-API-Version: 1
X-API-Supported-Versions: 1
```

## Current Versions

| Version | Status     | Sunset Date | Notes                        |
|---------|------------|-------------|------------------------------|
| v1      | Supported  | —           | Current stable version       |

## Deprecation Notices

### Version-level (automatic)

`VersionResolverMiddleware` runs on every request. When a deprecated version is detected it automatically injects:

```
Deprecation: true
Sunset: 2025-12-31
Link: </v2>; rel="successor-version"
```

### Endpoint-level (opt-in)

Use the `@Deprecated()` decorator on any controller or handler. The global `DeprecationInterceptor` reads this metadata and sets the same headers plus a human-readable notice:

```typescript
import { Deprecated } from '../versioning/decorators/deprecated.decorator';

@Get('old-endpoint')
@Deprecated({ sunsetDate: '2025-12-31', successorVersion: '2', reason: 'Use /new-endpoint instead.' })
async oldEndpoint() { ... }
```

Response headers emitted:
```
Deprecation: true
Sunset: 2025-12-31
Link: </v2>; rel="successor-version"
X-Deprecation-Notice: This endpoint is deprecated. Use /new-endpoint instead. Sunset date: 2025-12-31. Please migrate to v2.
```

### Handler-pinned version enforcement (opt-in)

Use the `@ApiVersion()` decorator to pin a controller or handler to a specific version regardless of which URL/header the caller used. `VersionCompatibilityGuard`, registered globally in `main.ts`, reads this metadata and rejects the request with `410 Gone` if that version has since been sunset — a defense-in-depth check independent of `VersionResolverMiddleware`'s request-level resolution:

```typescript
import { ApiVersion } from '../versioning/decorators/api-version.decorator';

@Get('legacy-only')
@ApiVersion('1')
async legacyOnlyEndpoint() { ... }
```

## Architecture

| Component                        | Location                                              | Role                                                    |
|----------------------------------|-------------------------------------------------------|---------------------------------------------------------|
| `VersioningType.URI`             | `src/main.ts`                                         | Enables NestJS URI versioning globally                  |
| `VersionResolverMiddleware`      | `src/versioning/middleware/`                          | Resolves version, rejects unsupported, sets negotiation/deprecation headers |
| `DeprecationInterceptor`         | `src/versioning/interceptors/`                        | Reads `@Deprecated()` metadata, sets response headers   |
| `VersionCompatibilityGuard`      | `src/versioning/guards/`                              | Registered globally in `main.ts`; enforces `@ApiVersion()`-pinned handlers against the live registry |
| `VersionManagerService`          | `src/versioning/version-manager.service.ts`           | Version registry and status queries                     |
| `@Deprecated()` decorator        | `src/versioning/decorators/deprecated.decorator.ts`   | Marks individual endpoints as deprecated                |
| `@ApiVersion()` decorator        | `src/versioning/decorators/api-version.decorator.ts`  | Pins a controller/handler to a version string, enforced by `VersionCompatibilityGuard` |

## GraphQL Versioning & Deprecation

The GraphQL surface (`/graphql`) follows the same version registry as REST, exposed
through two mechanisms instead of response headers (GraphQL has no per-field headers):

- **Schema-level version query** — `ApiVersionResolver` (`src/graphQL-API/resolvers/api-version.resolver.ts`)
  exposes an `apiVersion` query backed by the same `VersionManagerService` used by REST,
  so GraphQL clients can read the current version, status, and sunset date:
  ```graphql
  query {
    apiVersion { version status sunsetDate successorVersion description }
  }
  ```
- **Field-level deprecation** — use GraphQL's native `deprecationReason` option (surfaced
  in introspection and IDEs like GraphiQL/Apollo Studio) on any `@Field()` or `@Query()`
  that is superseded:
  ```typescript
  @Query(() => GqlUserType, { deprecationReason: 'Use `me` instead.' })
  ```

## REST Endpoints Currently Marked Deprecated

| Endpoint | Sunset | Successor | Reason |
|---|---|---|---|
| `GET /trades/user/:userId` | 2025-12-31 | v2 (`GET /trades/user/:userId/history`) | Superseded by a richer, paginated history endpoint. |

## Adding a New Version

1. Add the version entry to `VersionManagerService.config.versions`:
   ```typescript
   '2': { status: VersionStatus.SUPPORTED, description: 'Next generation API.' }
   ```
2. Annotate the new handlers with `@Version('2')`, or a controller with
   `@Controller({ path: 'signals', version: '2' })`. Use `version: ['1', '2']` for
   controllers that are unchanged between versions. Everything else stays on v1.
3. Once v1 should be phased out, mark it `DEPRECATED` with a `sunsetDate` and
   `successorVersion: '2'`. It returns 410 Gone after the sunset date.
4. Update this document.

## Migration Guide

### Unversioned → v1
- Prefix every request path with `/v1` (e.g. `/signals` → `/v1/signals`).
- Update callback and webhook URLs registered with third parties.

## Best Practices
- Always specify the version explicitly in the URL.
- Monitor `Deprecation` and `Sunset` response headers in your client.
- Plan migrations well before sunset dates.
- Use the latest stable version for all new integrations.
