import { NotFoundException } from '@nestjs/common';
import { VersionResolverMiddleware } from './version-resolver.middleware';
import { VersionManagerService } from '../version-manager.service';
import { VersionStatus } from '../interfaces/version-config.interface';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildMockRes() {
  const headers: Record<string, string> = {};
  return {
    setHeader: jest.fn((k: string, v: string) => { headers[k] = v; }),
    _headers: headers,
  };
}

function buildMockReq(path: string, headerVersion?: string) {
  return {
    path,
    headers: headerVersion ? { 'api-version': headerVersion } : {},
  } as any;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

const config = {
  defaultVersion: '1',
  versions: {
    '1': { status: VersionStatus.DEPRECATED, sunsetDate: '2099-12-31', successorVersion: '2' },
    '2': { status: VersionStatus.SUPPORTED, description: 'Current stable version.' },
  },
};

describe('VersionResolverMiddleware', () => {
  let middleware: VersionResolverMiddleware;
  let versionManager: VersionManagerService;

  beforeEach(async () => {
    versionManager = new VersionManagerService(config);
    middleware = new VersionResolverMiddleware(versionManager);
  });

  it('resolves version from URL path', () => {
    const req = buildMockReq('/v2/signals');
    const res = buildMockRes();
    const next = jest.fn();

    middleware.use(req, res as any, next);

    expect(req['apiVersion']).toBe('2');
    expect(next).toHaveBeenCalled();
  });

  it('resolves version from api-version header when no URL version', () => {
    const req = buildMockReq('/api/signals', '2');
    const res = buildMockRes();
    const next = jest.fn();

    middleware.use(req, res as any, next);

    expect(req['apiVersion']).toBe('2');
    expect(next).toHaveBeenCalled();
  });

  it('falls back to default version when no version info present', () => {
    const req = buildMockReq('/health');
    const res = buildMockRes();
    const next = jest.fn();

    middleware.use(req, res as any, next);

    expect(req['apiVersion']).toBe(versionManager.getDefaultVersion());
    expect(next).toHaveBeenCalled();
  });

  it('throws NotFoundException for unsupported version', () => {
    const req = buildMockReq('/v99/signals');
    const res = buildMockRes();
    const next = jest.fn();

    expect(() => middleware.use(req, res as any, next)).toThrow(NotFoundException);
    expect(next).not.toHaveBeenCalled();
  });

  it('sets Deprecation headers for deprecated version (v1)', () => {
    const req = buildMockReq('/v1/signals');
    const res = buildMockRes();
    const next = jest.fn();

    middleware.use(req, res as any, next);

    expect(res.setHeader).toHaveBeenCalledWith('Deprecation', 'true');
    expect(res.setHeader).toHaveBeenCalledWith('Sunset', '2099-12-31');
    expect(res.setHeader).toHaveBeenCalledWith(
      'Link',
      '</v2>; rel="successor-version"',
    );
    expect(next).toHaveBeenCalled();
  });

  it('does NOT set Deprecation headers for current version (v2)', () => {
    const req = buildMockReq('/v2/signals');
    const res = buildMockRes();
    const next = jest.fn();

    middleware.use(req, res as any, next);

    expect(res.setHeader).not.toHaveBeenCalledWith('Deprecation', 'true');
    expect(next).toHaveBeenCalled();
  });

  it('URL version takes precedence over header version', () => {
    const req = buildMockReq('/v2/signals', '1');
    const res = buildMockRes();
    const next = jest.fn();

    middleware.use(req, res as any, next);

    expect(req['apiVersion']).toBe('2');
  });

  it('throws NotFoundException for sunset version', () => {
    // Temporarily override isSupported to simulate a sunset version
    jest.spyOn(versionManager, 'isSupported').mockReturnValue(false);
    const req = buildMockReq('/v1/signals');
    const res = buildMockRes();
    const next = jest.fn();

    expect(() => middleware.use(req, res as any, next)).toThrow(NotFoundException);
  });

  describe('version negotiation headers', () => {
    it('sets X-API-Version to the resolved version for a supported, non-deprecated request', () => {
      const req = buildMockReq('/v2/signals');
      const res = buildMockRes();
      const next = jest.fn();

      middleware.use(req, res as any, next);

      expect(res.setHeader).toHaveBeenCalledWith('X-API-Version', '2');
    });

    it('sets X-API-Supported-Versions listing every supported version', () => {
      const req = buildMockReq('/v2/signals');
      const res = buildMockRes();
      const next = jest.fn();

      middleware.use(req, res as any, next);

      const call = (res.setHeader as jest.Mock).mock.calls.find(
        (c: any[]) => c[0] === 'X-API-Supported-Versions',
      );
      expect(call).toBeDefined();
      expect(call[1]).toContain('1');
      expect(call[1]).toContain('2');
    });

    it('sets X-API-Version even when falling back to the default version', () => {
      const req = buildMockReq('/health');
      const res = buildMockRes();
      const next = jest.fn();

      middleware.use(req, res as any, next);

      expect(res.setHeader).toHaveBeenCalledWith('X-API-Version', versionManager.getDefaultVersion());
    });

    it('does NOT set negotiation headers when the version is rejected', () => {
      const req = buildMockReq('/v99/signals');
      const res = buildMockRes();
      const next = jest.fn();

      expect(() => middleware.use(req, res as any, next)).toThrow(NotFoundException);
      expect(res.setHeader).not.toHaveBeenCalledWith('X-API-Version', '99');
    });
  });
});
