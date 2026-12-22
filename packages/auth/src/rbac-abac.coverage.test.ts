import { describe, it, expect } from 'vitest';
import { RBACManager, createUsePermissions, COMMON_ROLES } from './rbac';
import {
  conditions,
  ABACEvaluator,
  createPolicy,
  allowRule,
  denyRule,
  type ABACContext,
} from './abac';

function rbac() {
  const m = new RBACManager();
  m.defineRoles(COMMON_ROLES);
  return m;
}

describe('RBACManager', () => {
  it('resolves inherited permissions through the hierarchy', () => {
    const m = rbac();
    expect(m.getRolePermissions('viewer')).toEqual(['read']);
    expect(new Set(m.getRolePermissions('owner'))).toEqual(
      new Set(['billing', 'configure', 'delete', 'manage', 'write', 'update', 'read']),
    );
    expect(m.getRolePermissions('nope')).toEqual([]);
  });

  it('survives circular inherits chains', () => {
    const m = new RBACManager();
    m.defineRole({ name: 'a', inherits: 'b', permissions: ['pa'] });
    m.defineRole({ name: 'b', inherits: 'a', permissions: ['pb'] });
    expect(new Set(m.getRolePermissions('a'))).toEqual(new Set(['pa', 'pb']));
    expect(m.hasRole({ roles: ['a'], permissions: [] }, 'zzz')).toBe(false);
    expect(m.hasRole({ roles: ['a'], permissions: [] }, 'b')).toBe(true);
  });

  it('checks permissions from roles and direct grants', () => {
    const m = rbac();
    const editor = { roles: ['editor'], permissions: [] };
    expect(m.hasPermission(editor, 'read')).toBe(true);
    expect(m.hasPermission(editor, 'delete')).toBe(false);
    expect(m.hasPermission({ roles: [], permissions: ['delete'] }, 'delete')).toBe(true);
    expect(m.hasAnyPermission(editor, ['delete', 'write'])).toBe(true);
    expect(m.hasAnyPermission(editor, ['delete', 'billing'])).toBe(false);
    expect(m.hasAllPermissions(editor, ['read', 'write'])).toBe(true);
    expect(m.hasAllPermissions(editor, ['read', 'delete'])).toBe(false);
    expect(m.getUserPermissions(['viewer', 'editor']).sort()).toEqual(['read', 'update', 'write']);
  });

  it('hasRole follows inheritance downward only', () => {
    const m = rbac();
    const admin = { roles: ['admin'], permissions: [] };
    expect(m.hasRole(admin, 'admin')).toBe(true);
    expect(m.hasRole(admin, 'viewer')).toBe(true);
    expect(m.hasRole(admin, 'owner')).toBe(false);
    expect(m.hasRole({ roles: ['unknown'], permissions: [] }, 'viewer')).toBe(false);
  });

  it('enforces route configs (any/all roles, permissions, unconfigured routes)', () => {
    const m = rbac();
    m.configureRoutes({
      '/admin': { roles: ['admin'] },
      '/both': { roles: ['editor', 'admin'], match: 'all' },
    });
    m.configureRoutes({ '/billing': { permissions: ['billing', 'read'] }, '/empty': { roles: [], permissions: [] } });

    const viewer = { roles: ['viewer'], permissions: [] };
    const admin = { roles: ['admin'], permissions: [] };
    const owner = { roles: ['owner'], permissions: [] };
    const editor = { roles: ['editor'], permissions: [] };

    expect(m.canAccessRoute(viewer, '/public')).toBe(true);
    expect(m.canAccessRoute(viewer, '/empty')).toBe(true);
    expect(m.canAccessRoute(viewer, '/admin')).toBe(false);
    expect(m.canAccessRoute(admin, '/admin')).toBe(true);
    expect(m.canAccessRoute(owner, '/admin')).toBe(true);

    expect(m.canAccessRoute(editor, '/both')).toBe(false);
    expect(m.canAccessRoute(admin, '/both')).toBe(true);

    expect(m.canAccessRoute(admin, '/billing')).toBe(false);
    expect(m.canAccessRoute(owner, '/billing')).toBe(true);

    expect(m.getRouteConfig('/admin')).toEqual({ roles: ['admin'] });
    expect(m.getRouteConfig('/nope')).toBeUndefined();

    const mw = m.createMiddleware();
    expect(mw('/admin', viewer)).toEqual({ allowed: false, reason: 'Insufficient permissions' });
    expect(mw('/admin', admin)).toEqual({ allowed: true });
  });

  it('createUsePermissions exposes bound helpers', () => {
    const m = rbac();
    m.configureRoutes({ '/admin': { roles: ['admin'] } });
    const usePermissions = createUsePermissions(m);
    const p = usePermissions({ roles: ['editor'], permissions: [] });
    expect(p.hasPermission('write')).toBe(true);
    expect(p.hasAnyPermission(['x', 'read'])).toBe(true);
    expect(p.hasAllPermissions(['read', 'manage'])).toBe(false);
    expect(p.hasRole('viewer')).toBe(true);
    expect(p.canAccessRoute('/admin')).toBe(false);
    expect(p.permissions.sort()).toEqual(['read', 'update', 'write']);
    // PJK-22: direct permissions are added to the role's, not substituted.
    expect(usePermissions({ roles: ['editor'], permissions: ['custom'] }).permissions.sort()).toEqual(['custom', 'read', 'update', 'write']);
  });

  it('canAccessRoute normalises paths and matches [param] and * patterns, most specific first (PJK-18)', () => {
    const m = rbac();
    m.configureRoutes({
      '/admin': { roles: ['admin'] },
      '/admin/*': { roles: ['admin'] },
      '/admin/help/*': { roles: ['viewer'] },
      '/users/[id]/billing': { roles: ['owner'] },
    });
    const viewer = { roles: ['viewer'], permissions: [] };
    const owner = { roles: ['owner'], permissions: [] };
    for (const p of ['/admin/', '//admin', '/admin//', '/x/../admin', '/%61dmin', '/admin?x=1', '/admin/users/1', '/admin/./users']) {
      expect(m.canAccessRoute(viewer, p), p).toBe(false);
      expect(m.canAccessRoute(owner, p), p).toBe(true);
    }
    expect(m.canAccessRoute(viewer, '/admin/help/faq')).toBe(true);
    expect(m.canAccessRoute(viewer, '/users/42/billing')).toBe(false);
    expect(m.canAccessRoute(owner, '/users/42/billing/')).toBe(true);
    expect(m.canAccessRoute(viewer, '/users/42')).toBe(true);
    // Object.prototype keys are not configs.
    expect(m.canAccessRoute(viewer, 'constructor')).toBe(true);
    expect(m.getRouteConfig('__proto__')).toBeUndefined();
  });

  it('defaultDeny refuses routes no rule covers', () => {
    const m = new RBACManager({ defaultDeny: true });
    m.defineRoles(COMMON_ROLES);
    m.configureRoutes({ '/public/*': {} });
    const viewer = { roles: ['viewer'], permissions: [] };
    expect(m.canAccessRoute(viewer, '/public/page')).toBe(true);
    expect(m.canAccessRoute(viewer, '/secret')).toBe(false);
  });
});

describe('ABAC conditions', () => {
  it('ipInRange matches CIDR ranges and fails closed on bad input', () => {
    const c = conditions.ipInRange('10.0.0.0/8');
    expect(c({ ip: '10.1.2.3' })).toBe(true);
    expect(c({ ip: '11.0.0.1' })).toBe(false);
    expect(c({})).toBe(false);
    expect(c({ ip: '10.0.0' })).toBe(false);
    expect(c({ ip: '10.0.0.256' })).toBe(false);
    expect(c({ ip: '10.0.0.x' })).toBe(false);
    expect(conditions.ipInRange('192.168.1.5')({ ip: '192.168.1.5' })).toBe(true);
    expect(conditions.ipInRange('192.168.1.5')({ ip: '192.168.1.6' })).toBe(false);
    expect(conditions.ipInRange('0.0.0.0/0')({ ip: '8.8.8.8' })).toBe(true);
    expect(conditions.ipInRange('bad/8')({ ip: '1.2.3.4' })).toBe(false);
    expect(conditions.ipInRange('10.0.0.0/33')({ ip: '10.0.0.1' })).toBe(false);
    expect(conditions.ipInRange('10.0.0.0/x')({ ip: '10.0.0.1' })).toBe(false);
  });

  it('an empty or malformed prefix length fails closed instead of matching everything', () => {
    for (const cidr of ['10.0.0.0/', '10.0.0.0/ ', '10.0.0.0/+8', '10.0.0.0/0x8', '10.0.0.0/8.0']) {
      expect(conditions.ipInRange(cidr)({ ip: '8.8.8.8' }), cidr).toBe(false);
    }
    expect(conditions.ipInRange('10.0.0.0/8')({ ip: '10.1.2.3' })).toBe(true);
  });

  it('businessHours checks weekday and hour (local time)', () => {
    const c = conditions.businessHours();
    expect(c({ time: new Date(2024, 0, 1, 10).getTime() })).toBe(true); // Mon 10:00
    expect(c({ time: new Date(2024, 0, 1, 17).getTime() })).toBe(false); // Mon 17:00
    expect(c({ time: new Date(2024, 0, 1, 8).getTime() })).toBe(false);
    expect(c({ time: new Date(2024, 0, 6, 10).getTime() })).toBe(false); // Sat
    expect(conditions.businessHours(0, 24)({ time: new Date(2024, 0, 7, 12).getTime() })).toBe(false); // Sun
    expect(typeof c({})).toBe('boolean');
  });

  it('device, risk, ownership, role and sensitivity conditions', () => {
    expect(conditions.trustedDevice()({ device: { trusted: true } })).toBe(true);
    expect(conditions.trustedDevice()({ device: {} })).toBe(false);
    expect(conditions.trustedDevice()({})).toBe(false);
    expect(conditions.mobileDevice()({ device: { type: 'mobile' } })).toBe(true);
    expect(conditions.mobileDevice()({ device: { type: 'desktop' } })).toBe(false);

    expect(conditions.lowRisk()({ riskScore: 50 })).toBe(true);
    expect(conditions.lowRisk()({ riskScore: 51 })).toBe(false);
    expect(conditions.lowRisk(10)({ riskScore: 11 })).toBe(false);

    const owner = conditions.resourceOwner();
    expect(owner({ userId: 'u1', resource: { owner: 'u1' } })).toBe(true);
    expect(owner({ userId: 'u1', resource: { owner: 'u2' } })).toBe(false);
    expect(owner({ resource: { owner: 'u1' } })).toBe(false);
    expect(owner({ userId: 'u1' })).toBe(false);

    expect(conditions.hasRole('admin')({ roles: ['admin'] })).toBe(true);
    expect(conditions.hasRole('admin')({ roles: ['user'] })).toBe(false);
    expect(conditions.hasRole('admin')({})).toBe(false);

    const internal = conditions.maxSensitivity('internal');
    expect(internal({})).toBe(true);
    expect(internal({ resource: { sensitivity: 'internal' } })).toBe(true);
    expect(internal({ resource: { sensitivity: 'confidential' } })).toBe(false);
    expect(internal({ resource: { sensitivity: 'secret' as never } })).toBe(false);
    expect(conditions.maxSensitivity('bogus' as never)({})).toBe(false);
  });

  it('and / or / not combinators', () => {
    const t = () => true;
    const f = () => false;
    expect(conditions.and(t, t)({})).toBe(true);
    expect(conditions.and(t, f)({})).toBe(false);
    expect(conditions.or(f, t)({})).toBe(true);
    expect(conditions.or(f, f)({})).toBe(false);
    expect(conditions.not(f)({})).toBe(true);
    expect(conditions.not(t)({})).toBe(false);
  });
});

describe('ABACEvaluator', () => {
  const ev = new ABACEvaluator();
  ev.addPolicies([
    createPolicy('internal', [
      allowRule('office', conditions.ipInRange('10.0.0.0/8')),
      denyRule('risky', (ctx: ABACContext) => (ctx.riskScore ?? 0) > 80),
    ]),
    createPolicy('open', [], 'allow'),
    createPolicy('owner-only', [allowRule('owner', conditions.resourceOwner())]),
  ]);
  ev.addPolicy({ name: 'implicit-default', rules: [] });

  it('higher-priority deny wins over allow', () => {
    expect(ev.evaluatePolicy('internal', { ip: '10.0.0.1' })).toBe('allow');
    expect(ev.evaluatePolicy('internal', { ip: '10.0.0.1', riskScore: 90 })).toBe('deny');
    expect(ev.evaluatePolicy('internal', { ip: '8.8.8.8' })).toBe('deny');
  });

  it('applies default effects and denies unknown policies', () => {
    expect(ev.evaluatePolicy('open', {})).toBe('allow');
    expect(ev.evaluatePolicy('implicit-default', {})).toBe('deny');
    expect(ev.evaluatePolicy('missing', {})).toBe('deny');
  });

  it('evaluate denies when any policy denies', () => {
    const ctx = { ip: '10.0.0.1', userId: 'u', resource: { owner: 'u' } };
    expect(ev.evaluate(['internal', 'owner-only'], ctx)).toBe('allow');
    expect(ev.isAllowed(['internal', 'owner-only'], ctx)).toBe(true);
    expect(ev.isAllowed(['internal', 'owner-only'], { ...ctx, userId: 'v' })).toBe(false);
    expect(ev.isAllowed(['internal', 'missing'], ctx)).toBe(false);
  });

  it('middleware reports allowed / denied', () => {
    const mw = ev.createMiddleware(['internal']);
    expect(mw({ ip: '10.9.9.9' })).toEqual({ allowed: true });
    expect(mw({ ip: '1.1.1.1' })).toEqual({ allowed: false, reason: 'Access denied by ABAC policy' });
  });

  it('rule helpers set effect and default priority', () => {
    expect(allowRule('a', () => true)).toMatchObject({ effect: 'allow', priority: 0 });
    expect(denyRule('d', () => true)).toMatchObject({ effect: 'deny', priority: 100 });
    expect(createPolicy('p', [])).toEqual({ name: 'p', rules: [], defaultEffect: 'deny' });
  });
});
