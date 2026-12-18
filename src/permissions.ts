/**
 * Permission configuration for RBAC system
 * Defines roles and their associated permissions in entity:action format
 */

/** All available permissions in the system */
export const PERMISSIONS = {
  // Operator permissions
  OPERATOR_READ: 'operator:read',
  OPERATOR_WRITE: 'operator:write',
  OPERATOR_DELETE: 'operator:delete',

  // User permissions
  USER_READ: 'user:read',
  USER_WRITE: 'user:write',
  USER_DELETE: 'user:delete',

  // Project permissions
  PROJECT_READ: 'project:read',
  PROJECT_WRITE: 'project:write',
  PROJECT_DELETE: 'project:delete',

  // Agent permissions
  AGENT_READ: 'agent:read',
  AGENT_WRITE: 'agent:write',
  AGENT_DELETE: 'agent:delete',

  // Conversation permissions
  CONVERSATION_READ: 'conversation:read',
  CONVERSATION_WRITE: 'conversation:write',
  CONVERSATION_DELETE: 'conversation:delete',

  // Stage permissions
  STAGE_READ: 'stage:read',
  STAGE_WRITE: 'stage:write',
  STAGE_DELETE: 'stage:delete',

  // Classifier permissions
  CLASSIFIER_READ: 'classifier:read',
  CLASSIFIER_WRITE: 'classifier:write',
  CLASSIFIER_DELETE: 'classifier:delete',

  // Context Transformer permissions
  CONTEXT_TRANSFORMER_READ: 'context_transformer:read',
  CONTEXT_TRANSFORMER_WRITE: 'context_transformer:write',
  CONTEXT_TRANSFORMER_DELETE: 'context_transformer:delete',

  // Tool permissions
  TOOL_READ: 'tool:read',
  TOOL_WRITE: 'tool:write',
  TOOL_DELETE: 'tool:delete',

  // Global Action permissions
  GLOBAL_ACTION_READ: 'global_action:read',
  GLOBAL_ACTION_WRITE: 'global_action:write',
  GLOBAL_ACTION_DELETE: 'global_action:delete',

  // Guardrail permissions
  GUARDRAIL_READ: 'guardrail:read',
  GUARDRAIL_WRITE: 'guardrail:write',
  GUARDRAIL_DELETE: 'guardrail:delete',

  // Sample Copy permissions
  SAMPLE_COPY_READ: 'sample_copy:read',
  SAMPLE_COPY_WRITE: 'sample_copy:write',
  SAMPLE_COPY_DELETE: 'sample_copy:delete',

  // Copy Decorator permissions
  COPY_DECORATOR_READ: 'copy_decorator:read',
  COPY_DECORATOR_WRITE: 'copy_decorator:write',
  COPY_DECORATOR_DELETE: 'copy_decorator:delete',

  // Environment permissions
  ENVIRONMENT_READ: 'environment:read',
  ENVIRONMENT_WRITE: 'environment:write',
  ENVIRONMENT_DELETE: 'environment:delete',

  // Knowledge permissions
  KNOWLEDGE_READ: 'knowledge:read',
  KNOWLEDGE_WRITE: 'knowledge:write',
  KNOWLEDGE_DELETE: 'knowledge:delete',

  // Issue permissions
  ISSUE_READ: 'issue:read',
  ISSUE_WRITE: 'issue:write',
  ISSUE_DELETE: 'issue:delete',

  // Provider permissions
  PROVIDER_READ: 'provider:read',
  PROVIDER_WRITE: 'provider:write',
  PROVIDER_DELETE: 'provider:delete',

  // API Key permissions
  API_KEY_READ: 'api_key:read',
  API_KEY_WRITE: 'api_key:write',
  API_KEY_DELETE: 'api_key:delete',

  // Migration permissions
  MIGRATION_EXPORT: 'migration:export',
  MIGRATION_IMPORT: 'migration:import',

  // Secrets permissions
  SECRETS_READ: 'secrets:read',
  SECRETS_DELETE: 'secrets:delete',
  SECRETS_REVEAL: 'secrets:reveal',

  // Tester permissions
  TESTER_READ: 'tester:read',
  TESTER_WRITE: 'tester:write',
  TESTER_DELETE: 'tester:delete',

  // Scenario permissions
  SCENARIO_READ: 'scenario:read',
  SCENARIO_WRITE: 'scenario:write',
  SCENARIO_DELETE: 'scenario:delete',

  // Scenario Run permissions
  SCENARIO_RUN_READ: 'scenario_run:read',
  SCENARIO_RUN_WRITE: 'scenario_run:write',

  // Benchmark permissions
  BENCHMARK_READ: 'benchmark:read',
  BENCHMARK_WRITE: 'benchmark:write',
  BENCHMARK_RUN: 'benchmark:run',

  // Quick Prompt permissions
  QUICK_PROMPT_READ: 'quick_prompt:read',
  QUICK_PROMPT_WRITE: 'quick_prompt:write',
  QUICK_PROMPT_DELETE: 'quick_prompt:delete',

  // System permissions
  SYSTEM_CONFIG: 'system:config',
  SYSTEM_MONITORING: 'system:monitoring',
  AUDIT_READ: 'audit:read',
  AUDIT_ERASURE: 'audit:erasure',
  ANALYTICS_READ: 'analytics:read',
} as const;

/** Type for permission values */
export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

/** Role definitions with their associated permissions */
export const ROLES = {
  super_admin: {
    name: 'Super Admin',
    description: 'Full system access with all permissions',
    permissions: Object.values(PERMISSIONS),
  },
  content_manager: {
    name: 'Content Manager',
    description: 'Manage content entities (agents, conversations, users, knowledge)',
    permissions: [
      PERMISSIONS.USER_READ,
      PERMISSIONS.USER_WRITE,
      PERMISSIONS.USER_DELETE,
      PERMISSIONS.PROJECT_READ,
      PERMISSIONS.PROJECT_WRITE,
      PERMISSIONS.AGENT_READ,
      PERMISSIONS.AGENT_WRITE,
      PERMISSIONS.AGENT_DELETE,
      PERMISSIONS.CONVERSATION_READ,
      PERMISSIONS.CONVERSATION_DELETE,
      PERMISSIONS.STAGE_READ,
      PERMISSIONS.STAGE_WRITE,
      PERMISSIONS.STAGE_DELETE,
      PERMISSIONS.CLASSIFIER_READ,
      PERMISSIONS.CLASSIFIER_WRITE,
      PERMISSIONS.CLASSIFIER_DELETE,
      PERMISSIONS.CONTEXT_TRANSFORMER_READ,
      PERMISSIONS.CONTEXT_TRANSFORMER_WRITE,
      PERMISSIONS.CONTEXT_TRANSFORMER_DELETE,
      PERMISSIONS.TOOL_READ,
      PERMISSIONS.TOOL_WRITE,
      PERMISSIONS.TOOL_DELETE,
      PERMISSIONS.GLOBAL_ACTION_READ,
      PERMISSIONS.GLOBAL_ACTION_WRITE,
      PERMISSIONS.GLOBAL_ACTION_DELETE,
      PERMISSIONS.GUARDRAIL_READ,
      PERMISSIONS.GUARDRAIL_WRITE,
      PERMISSIONS.GUARDRAIL_DELETE,
      PERMISSIONS.SAMPLE_COPY_READ,
      PERMISSIONS.SAMPLE_COPY_WRITE,
      PERMISSIONS.SAMPLE_COPY_DELETE,
      PERMISSIONS.COPY_DECORATOR_READ,
      PERMISSIONS.COPY_DECORATOR_WRITE,
      PERMISSIONS.COPY_DECORATOR_DELETE,
      PERMISSIONS.KNOWLEDGE_READ,
      PERMISSIONS.KNOWLEDGE_WRITE,
      PERMISSIONS.KNOWLEDGE_DELETE,
      PERMISSIONS.PROVIDER_READ,
      PERMISSIONS.PROVIDER_WRITE,
      PERMISSIONS.API_KEY_READ,
      PERMISSIONS.API_KEY_WRITE,
      PERMISSIONS.API_KEY_DELETE,
      PERMISSIONS.SECRETS_READ,
      PERMISSIONS.SECRETS_DELETE,
      PERMISSIONS.TESTER_READ,
      PERMISSIONS.TESTER_WRITE,
      PERMISSIONS.TESTER_DELETE,
      PERMISSIONS.SCENARIO_READ,
      PERMISSIONS.SCENARIO_WRITE,
      PERMISSIONS.SCENARIO_DELETE,
      PERMISSIONS.SCENARIO_RUN_READ,
      PERMISSIONS.SCENARIO_RUN_WRITE,
      PERMISSIONS.QUICK_PROMPT_READ,
      PERMISSIONS.QUICK_PROMPT_WRITE,
      PERMISSIONS.QUICK_PROMPT_DELETE,
      PERMISSIONS.AUDIT_READ,
      PERMISSIONS.ANALYTICS_READ,
    ],
  },
  support: {
    name: 'Support',
    description: 'View and assist with user-related issues',
    permissions: [
      PERMISSIONS.USER_READ,
      PERMISSIONS.USER_WRITE,
      PERMISSIONS.PROJECT_READ,
      PERMISSIONS.CONVERSATION_READ,
      PERMISSIONS.ISSUE_READ,
      PERMISSIONS.ISSUE_WRITE,
      PERMISSIONS.AUDIT_READ,
    ],
  },
  developer: {
    name: 'Developer',
    description: 'Technical access for development and debugging',
    permissions: [
      PERMISSIONS.USER_READ,
      PERMISSIONS.PROJECT_READ,
      PERMISSIONS.AGENT_READ,
      PERMISSIONS.CONVERSATION_READ,
      PERMISSIONS.STAGE_READ,
      PERMISSIONS.CLASSIFIER_READ,
      PERMISSIONS.CONTEXT_TRANSFORMER_READ,
      PERMISSIONS.TOOL_READ,
      PERMISSIONS.GLOBAL_ACTION_READ,
      PERMISSIONS.GUARDRAIL_READ,
      PERMISSIONS.SAMPLE_COPY_READ,
      PERMISSIONS.COPY_DECORATOR_READ,
      PERMISSIONS.KNOWLEDGE_READ,
      PERMISSIONS.ISSUE_READ,
      PERMISSIONS.PROVIDER_READ,
      PERMISSIONS.API_KEY_READ,
      PERMISSIONS.TESTER_READ,
      PERMISSIONS.SCENARIO_READ,
      PERMISSIONS.SCENARIO_RUN_READ,
      PERMISSIONS.QUICK_PROMPT_READ,
      PERMISSIONS.SYSTEM_CONFIG,
      PERMISSIONS.AUDIT_READ,
      PERMISSIONS.ANALYTICS_READ,
    ],
  },
  viewer: {
    name: 'Viewer',
    description: 'Read-only access to most entities',
    permissions: [
      PERMISSIONS.USER_READ,
      PERMISSIONS.PROJECT_READ,
      PERMISSIONS.AGENT_READ,
      PERMISSIONS.CONVERSATION_READ,
      PERMISSIONS.STAGE_READ,
      PERMISSIONS.CLASSIFIER_READ,
      PERMISSIONS.CONTEXT_TRANSFORMER_READ,
      PERMISSIONS.TOOL_READ,
      PERMISSIONS.GLOBAL_ACTION_READ,
      PERMISSIONS.GUARDRAIL_READ,
      PERMISSIONS.SAMPLE_COPY_READ,
      PERMISSIONS.COPY_DECORATOR_READ,
      PERMISSIONS.KNOWLEDGE_READ,
      PERMISSIONS.ISSUE_READ,
      PERMISSIONS.PROVIDER_READ,
      PERMISSIONS.API_KEY_READ,
      PERMISSIONS.TESTER_READ,
      PERMISSIONS.SCENARIO_READ,
      PERMISSIONS.SCENARIO_RUN_READ,
      PERMISSIONS.QUICK_PROMPT_READ,
      PERMISSIONS.AUDIT_READ,
      PERMISSIONS.ANALYTICS_READ,
    ],
  },
} as const;

/** Type for role names */
export type RoleName = keyof typeof ROLES;

/**
 * Get all permissions for a given set of roles
 * @param roles - Array of role names
 * @returns Array of unique permissions
 */
export function getPermissionsForRoles(roles: string[]): Permission[] {
  const permissions = new Set<Permission>();

  for (const role of roles) {
    if (role in ROLES) {
      const roleConfig = ROLES[role as RoleName];
      roleConfig.permissions.forEach(permission => permissions.add(permission));
    }
  }

  return Array.from(permissions);
}

/**
 * Check if a set of roles has a specific permission
 * @param roles - Array of role names
 * @param permission - Permission to check
 * @returns True if any role has the permission
 */
export function hasPermission(roles: string[], permission: Permission): boolean {
  const permissions = getPermissionsForRoles(roles);
  return permissions.includes(permission);
}

/**
 * Check if a set of roles has all of the specified permissions
 * @param roles - Array of role names
 * @param requiredPermissions - Array of permissions to check
 * @returns True if roles have all required permissions
 */
export function hasAllPermissions(roles: string[], requiredPermissions: Permission[]): boolean {
  const permissions = getPermissionsForRoles(roles);
  return requiredPermissions.every(required => permissions.includes(required));
}

/**
 * Check if a set of roles has any of the specified permissions
 * @param roles - Array of role names
 * @param requiredPermissions - Array of permissions to check
 * @returns True if roles have at least one required permission
 */
export function hasAnyPermission(roles: string[], requiredPermissions: Permission[]): boolean {
  const permissions = getPermissionsForRoles(roles);
  return requiredPermissions.some(required => permissions.includes(required));
}
