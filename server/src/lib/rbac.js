/**
 * 4-layer Role-Based Access Control (RBAC) for Speedy 2.0.
 *
 * Layer 1 — Platform ("NPCI"): master_admin, super_admin, compliance_officer, platform_support
 * Layer 2 — Provider (Tenant): provider_owner, provider_dev, provider_moderator (in provider_members)
 * Layer 3 — End-user: user, bot, guest (in users.user_type)
 * Layer 4 — Chat / Room: owner, admin, member, subscriber (in chat_members.role)
 */

export const PLATFORM_ROLES = Object.freeze({
  MASTER_ADMIN: 'master_admin',
  SUPER_ADMIN: 'super_admin',
  COMPLIANCE_OFFICER: 'compliance_officer',
  PLATFORM_SUPPORT: 'platform_support',
  USER: 'user',
});

export const PROVIDER_ROLES = Object.freeze({
  OWNER: 'provider_owner',
  DEV: 'provider_dev',
  MODERATOR: 'provider_moderator',
});

export const USER_TYPES = Object.freeze({
  USER: 'user',
  BOT: 'bot',
  GUEST: 'guest',
});

export const CHAT_ROLES = Object.freeze({
  OWNER: 'owner',
  ADMIN: 'admin',
  MEMBER: 'member',
  SUBSCRIBER: 'subscriber',
});

const ELEVATED_PLATFORM_ROLES = new Set([
  PLATFORM_ROLES.MASTER_ADMIN,
  PLATFORM_ROLES.SUPER_ADMIN,
  PLATFORM_ROLES.COMPLIANCE_OFFICER,
  PLATFORM_ROLES.PLATFORM_SUPPORT,
  'admin', // legacy alias
]);

/** Normalize legacy `admin` role to `super_admin`. */
export function normalizePlatformRole(role) {
  if (role === 'admin') return PLATFORM_ROLES.SUPER_ADMIN;
  return role || PLATFORM_ROLES.USER;
}

export function isMasterAdmin(userOrRole) {
  const role = typeof userOrRole === 'string' ? userOrRole : userOrRole?.role;
  return normalizePlatformRole(role) === PLATFORM_ROLES.MASTER_ADMIN;
}

export function isSuperAdmin(userOrRole) {
  const role = typeof userOrRole === 'string' ? userOrRole : userOrRole?.role;
  const norm = normalizePlatformRole(role);
  return norm === PLATFORM_ROLES.SUPER_ADMIN;
}

export function isOperationalAdmin(userOrRole) {
  const role = typeof userOrRole === 'string' ? userOrRole : userOrRole?.role;
  const norm = normalizePlatformRole(role);
  return norm === PLATFORM_ROLES.SUPER_ADMIN || norm === PLATFORM_ROLES.MASTER_ADMIN;
}

export function hasPlatformRole(userOrRole, allowed = []) {
  const role = normalizePlatformRole(typeof userOrRole === 'string' ? userOrRole : userOrRole?.role);
  if (!ELEVATED_PLATFORM_ROLES.has(role) && !allowed.includes(PLATFORM_ROLES.USER)) return false;
  return allowed.map(normalizePlatformRole).includes(role);
}

export function hasProviderRole(memberRole, allowed = []) {
  return Boolean(memberRole) && allowed.includes(memberRole);
}

export function canSendInChat(chatType, memberRole) {
  if (chatType === 'channel') return memberRole === CHAT_ROLES.OWNER || memberRole === CHAT_ROLES.ADMIN;
  return memberRole !== CHAT_ROLES.SUBSCRIBER;
}
