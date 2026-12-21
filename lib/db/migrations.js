import { RESTRICTED_DISCOVERY_ACCESS_MIGRATION } from './restrictedDiscoveryMigration.js'
import { RECURRING_DISCOVERY_ACCESS_MIGRATION } from './recurringDiscoveryMigration.js'
import { DISCOVERY_NOTIFICATION_MIGRATION } from './discoveryNotificationMigration.js'

export const MIGRATIONS = Object.freeze([
  Object.freeze({
    id: '202607090001_phase26_persistence_foundation',
    description: 'Phase 26 persistence foundation tables for workspace, events, audit, and operator actions.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_schema_migrations (
        id TEXT PRIMARY KEY,
        description TEXT NOT NULL,
        applied_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS atlas_workspace_configurations (
        id TEXT PRIMARY KEY,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS atlas_workspace_sessions (
        id TEXT PRIMARY KEY,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS atlas_system_events (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_system_events_event_type ON atlas_system_events (event_type)`,
      `CREATE TABLE IF NOT EXISTS atlas_enterprise_audit_records (
        id TEXT PRIMARY KEY,
        category TEXT,
        severity TEXT,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS atlas_operator_actions (
        id TEXT PRIMARY KEY,
        status TEXT,
        severity TEXT,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
    ]),
  }),
  Object.freeze({
    id: '202607100001_phase27_identity_authorization_foundation',
    description: 'Phase 27 identity and session tables for authenticated workspace API foundations.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_users (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        provider_subject TEXT NOT NULL,
        display_name TEXT,
        email TEXT,
        role TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (provider, provider_subject)
      )`,
      `CREATE TABLE IF NOT EXISTS atlas_user_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES atlas_users(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        refreshed_at TIMESTAMPTZ DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_user_sessions_token_hash ON atlas_user_sessions (token_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_user_sessions_user_id ON atlas_user_sessions (user_id)`,
    ]),
  }),
  Object.freeze({
    id: '202607100002_phase27_organization_membership_foundation',
    description: 'Phase 27 organization and membership tables for protected organization workspace access.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_organizations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        status TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_by_user_id TEXT REFERENCES atlas_users(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS atlas_organization_memberships (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL REFERENCES atlas_organizations(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES atlas_users(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        status TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        revoked_at TIMESTAMPTZ
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_atlas_org_memberships_active_user
        ON atlas_organization_memberships (organization_id, user_id)
        WHERE status = 'active'`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_org_memberships_org_status
        ON atlas_organization_memberships (organization_id, status)`,
    ]),
  }),
  Object.freeze({
    id: '202607100003_phase28_team_workspace_collaboration_foundation',
    description: 'Phase 28 team workspaces, team memberships, and invitation tables for shared workspace collaboration.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_team_workspaces (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL REFERENCES atlas_organizations(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        status TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_by_user_id TEXT REFERENCES atlas_users(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        archived_at TIMESTAMPTZ
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_team_workspaces_org_status
        ON atlas_team_workspaces (organization_id, status)`,
      `CREATE TABLE IF NOT EXISTS atlas_team_workspace_memberships (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL REFERENCES atlas_organizations(id) ON DELETE CASCADE,
        team_workspace_id TEXT NOT NULL REFERENCES atlas_team_workspaces(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES atlas_users(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        status TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        revoked_at TIMESTAMPTZ
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_atlas_team_memberships_active_user
        ON atlas_team_workspace_memberships (team_workspace_id, user_id)
        WHERE status = 'active'`,
      `CREATE TABLE IF NOT EXISTS atlas_membership_invitations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL REFERENCES atlas_organizations(id) ON DELETE CASCADE,
        team_workspace_id TEXT REFERENCES atlas_team_workspaces(id) ON DELETE CASCADE,
        invitee_email TEXT,
        role TEXT NOT NULL,
        status TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        invited_by_user_id TEXT REFERENCES atlas_users(id),
        accepted_by_user_id TEXT REFERENCES atlas_users(id),
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        accepted_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_invitations_token_hash
        ON atlas_membership_invitations (token_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_invitations_org_status
        ON atlas_membership_invitations (organization_id, status)`,
    ]),
  }),
  Object.freeze({
    id: '202607100004_phase28_admin_session_governance_foundation',
    description: 'Phase 28 administration, session security, and collaboration governance support.',
    statements: Object.freeze([
      `ALTER TABLE atlas_user_sessions
        ADD COLUMN IF NOT EXISTS device_fingerprint TEXT`,
      `ALTER TABLE atlas_user_sessions
        ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ DEFAULT NOW()`,
      `ALTER TABLE atlas_user_sessions
        ADD COLUMN IF NOT EXISTS ip_address TEXT`,
      `ALTER TABLE atlas_user_sessions
        ADD COLUMN IF NOT EXISTS user_agent TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_user_sessions_user_status
        ON atlas_user_sessions (user_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_user_sessions_last_seen
        ON atlas_user_sessions (user_id, last_seen_at)`,
    ]),
  }),
  Object.freeze({
    id: '202607100005_phase29_tenant_isolation_audit_access_review',
    description: 'Phase 29 tenant-scoped persistence ownership and administrative audit lookup support.',
    statements: Object.freeze([
      `ALTER TABLE atlas_workspace_configurations
        ADD COLUMN IF NOT EXISTS organization_id TEXT`,
      `ALTER TABLE atlas_workspace_configurations
        ADD COLUMN IF NOT EXISTS team_workspace_id TEXT`,
      `ALTER TABLE atlas_workspace_configurations
        ADD COLUMN IF NOT EXISTS user_id TEXT`,
      `ALTER TABLE atlas_system_events
        ADD COLUMN IF NOT EXISTS organization_id TEXT`,
      `ALTER TABLE atlas_system_events
        ADD COLUMN IF NOT EXISTS team_workspace_id TEXT`,
      `ALTER TABLE atlas_system_events
        ADD COLUMN IF NOT EXISTS user_id TEXT`,
      `ALTER TABLE atlas_operator_actions
        ADD COLUMN IF NOT EXISTS organization_id TEXT`,
      `ALTER TABLE atlas_operator_actions
        ADD COLUMN IF NOT EXISTS team_workspace_id TEXT`,
      `ALTER TABLE atlas_operator_actions
        ADD COLUMN IF NOT EXISTS user_id TEXT`,
      `ALTER TABLE atlas_enterprise_audit_records
        ADD COLUMN IF NOT EXISTS organization_id TEXT`,
      `ALTER TABLE atlas_enterprise_audit_records
        ADD COLUMN IF NOT EXISTS team_workspace_id TEXT`,
      `ALTER TABLE atlas_enterprise_audit_records
        ADD COLUMN IF NOT EXISTS user_id TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_workspace_configurations_tenant
        ON atlas_workspace_configurations (organization_id, team_workspace_id, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_system_events_tenant
        ON atlas_system_events (organization_id, team_workspace_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_operator_actions_tenant
        ON atlas_operator_actions (organization_id, team_workspace_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_audit_records_tenant
        ON atlas_enterprise_audit_records (organization_id, team_workspace_id, category, created_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607100006_phase30_account_preferences_foundation',
    description: 'Phase 30 user account profiles and notification preference foundations.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_user_profiles (
        user_id TEXT PRIMARY KEY REFERENCES atlas_users(id) ON DELETE CASCADE,
        display_name TEXT,
        timezone TEXT,
        locale TEXT,
        preferred_workspace TEXT,
        accessibility_preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_user_profiles_preferred_workspace
        ON atlas_user_profiles (preferred_workspace)`,
      `CREATE TABLE IF NOT EXISTS atlas_notification_preferences (
        user_id TEXT PRIMARY KEY REFERENCES atlas_users(id) ON DELETE CASCADE,
        preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_notification_preferences_updated
        ON atlas_notification_preferences (updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607100007_phase30_notifications_activity_workflows',
    description: 'Phase 30 in-app notification center and tenant administration workflow foundations.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_in_app_notifications (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        user_id TEXT NOT NULL REFERENCES atlas_users(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        severity TEXT NOT NULL,
        status TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_in_app_notifications_user_status_created
        ON atlas_in_app_notifications (organization_id, team_workspace_id, user_id, status, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_in_app_notifications_tenant_created
        ON atlas_in_app_notifications (organization_id, team_workspace_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_tenant_administration_workflows (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        category TEXT NOT NULL,
        status TEXT NOT NULL,
        priority TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_tenant_workflows_status_updated
        ON atlas_tenant_administration_workflows (organization_id, team_workspace_id, status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_tenant_workflows_priority
        ON atlas_tenant_administration_workflows (organization_id, priority, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607100008_phase31_operator_intelligence',
    description: 'Phase 31 operator intelligence notification digest persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_notification_digests (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        user_id TEXT NOT NULL REFERENCES atlas_users(id) ON DELETE CASCADE,
        frequency TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_notification_digests_user_created
        ON atlas_notification_digests (organization_id, team_workspace_id, user_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_notification_digests_frequency
        ON atlas_notification_digests (organization_id, frequency, created_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607100009_phase31_admin_cases_command_center',
    description: 'Phase 31 administrative case management persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_administrative_cases (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        owner_user_id TEXT REFERENCES atlas_users(id),
        status TEXT NOT NULL,
        priority TEXT NOT NULL,
        due_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_administrative_cases_tenant_status
        ON atlas_administrative_cases (organization_id, team_workspace_id, status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_administrative_cases_priority_due
        ON atlas_administrative_cases (organization_id, priority, due_date)`,
    ]),
  }),
  Object.freeze({
    id: '202607100010_phase32_evidence_remediation',
    description: 'Phase 32 administrative evidence and remediation planning persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_administrative_evidence (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        related_case_id TEXT,
        evidence_type TEXT NOT NULL,
        severity TEXT NOT NULL,
        review_status TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_admin_evidence_case_review
        ON atlas_administrative_evidence (organization_id, team_workspace_id, related_case_id, review_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_admin_evidence_type_severity
        ON atlas_administrative_evidence (organization_id, evidence_type, severity, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_remediation_plans (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        related_case_id TEXT,
        approval_status TEXT NOT NULL,
        execution_status TEXT NOT NULL,
        priority TEXT NOT NULL,
        due_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_remediation_plans_status
        ON atlas_remediation_plans (organization_id, team_workspace_id, approval_status, execution_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_remediation_plans_due
        ON atlas_remediation_plans (organization_id, priority, due_date)`,
    ]),
  }),
  Object.freeze({
    id: '202607100011_phase32_governance_effectiveness',
    description: 'Phase 32 evidence governance and remediation effectiveness evaluation persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_evidence_governance_evaluations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        evidence_id TEXT NOT NULL,
        related_case_id TEXT,
        governance_status TEXT NOT NULL,
        risk_level TEXT NOT NULL,
        retention_review_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_evidence_governance_status
        ON atlas_evidence_governance_evaluations (organization_id, team_workspace_id, governance_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_evidence_governance_retention
        ON atlas_evidence_governance_evaluations (organization_id, risk_level, retention_review_date)`,
      `CREATE TABLE IF NOT EXISTS atlas_remediation_effectiveness_evaluations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        remediation_plan_id TEXT NOT NULL,
        related_case_id TEXT,
        effectiveness_rating TEXT NOT NULL,
        residual_risk TEXT NOT NULL,
        follow_up_due_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_remediation_effectiveness_rating
        ON atlas_remediation_effectiveness_evaluations (organization_id, team_workspace_id, effectiveness_rating, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_remediation_effectiveness_follow_up
        ON atlas_remediation_effectiveness_evaluations (organization_id, residual_risk, follow_up_due_date)`,
    ]),
  }),
  Object.freeze({
    id: '202607100012_phase33_policy_control_assurance',
    description: 'Phase 33 administrative policy governance, control assurance, and exception persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_administrative_policies (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        policy_domain TEXT NOT NULL,
        policy_status TEXT NOT NULL,
        review_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_administrative_policies_status
        ON atlas_administrative_policies (organization_id, team_workspace_id, policy_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_administrative_policies_review
        ON atlas_administrative_policies (organization_id, policy_domain, review_date)`,
      `CREATE TABLE IF NOT EXISTS atlas_control_assurance_evaluations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        policy_id TEXT,
        control_id TEXT NOT NULL,
        control_status TEXT NOT NULL,
        assurance_level TEXT NOT NULL,
        exception_due_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_control_assurance_status
        ON atlas_control_assurance_evaluations (organization_id, team_workspace_id, control_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_control_assurance_exception_due
        ON atlas_control_assurance_evaluations (organization_id, assurance_level, exception_due_date)`,
      `CREATE TABLE IF NOT EXISTS atlas_policy_exceptions (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        policy_id TEXT,
        control_id TEXT,
        exception_status TEXT NOT NULL,
        exception_severity TEXT NOT NULL,
        exception_due_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_policy_exceptions_status
        ON atlas_policy_exceptions (organization_id, team_workspace_id, exception_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_policy_exceptions_due
        ON atlas_policy_exceptions (organization_id, exception_severity, exception_due_date)`,
    ]),
  }),
  Object.freeze({
    id: '202607100013_phase34_attestation_control_testing',
    description: 'Phase 34 policy attestation and control testing persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_policy_attestations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        policy_id TEXT,
        control_id TEXT,
        attestation_status TEXT NOT NULL,
        expires_at TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_policy_attestations_status
        ON atlas_policy_attestations (organization_id, team_workspace_id, attestation_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_policy_attestations_expiry
        ON atlas_policy_attestations (organization_id, policy_id, expires_at)`,
      `CREATE TABLE IF NOT EXISTS atlas_control_tests (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        policy_id TEXT,
        control_id TEXT NOT NULL,
        test_status TEXT NOT NULL,
        next_test_due_at TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_control_tests_status
        ON atlas_control_tests (organization_id, team_workspace_id, test_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_control_tests_due
        ON atlas_control_tests (organization_id, control_id, next_test_due_at)`,
    ]),
  }),
  Object.freeze({
    id: '202607100014_phase34_compliance_operations',
    description: 'Phase 34 compliance evidence package and review workflow persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_evidence_packages (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        package_status TEXT NOT NULL,
        completeness_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_evidence_packages_status
        ON atlas_compliance_evidence_packages (organization_id, team_workspace_id, package_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_review_workflows (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        review_status TEXT NOT NULL,
        due_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_review_workflows_status
        ON atlas_compliance_review_workflows (organization_id, team_workspace_id, review_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_review_workflows_due
        ON atlas_compliance_review_workflows (organization_id, review_status, due_date)`,
    ]),
  }),
  Object.freeze({
    id: '202607100015_phase35_compliance_intake_review',
    description: 'Phase 35 compliance obligation, evidence request, and review finding persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_obligations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        obligation_domain TEXT NOT NULL,
        obligation_status TEXT NOT NULL,
        evidence_coverage_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_obligations_status
        ON atlas_compliance_obligations (organization_id, team_workspace_id, obligation_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_obligations_domain
        ON atlas_compliance_obligations (organization_id, obligation_domain, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_evidence_requests (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        request_status TEXT NOT NULL,
        request_priority TEXT NOT NULL,
        due_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_evidence_requests_status
        ON atlas_compliance_evidence_requests (organization_id, team_workspace_id, request_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_evidence_requests_priority
        ON atlas_compliance_evidence_requests (organization_id, request_priority, due_date)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_review_findings (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        finding_status TEXT NOT NULL,
        finding_severity TEXT NOT NULL,
        due_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_review_findings_status
        ON atlas_compliance_review_findings (organization_id, team_workspace_id, finding_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_review_findings_severity
        ON atlas_compliance_review_findings (organization_id, finding_severity, due_date)`,
    ]),
  }),
  Object.freeze({
    id: '202607100016_phase36_compliance_sla_escalation',
    description: 'Phase 36 compliance review SLA and escalation planning persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_review_sla_evaluations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        sla_status TEXT NOT NULL,
        sla_severity TEXT NOT NULL,
        due_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_review_sla_status
        ON atlas_compliance_review_sla_evaluations (organization_id, team_workspace_id, sla_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_review_sla_due
        ON atlas_compliance_review_sla_evaluations (organization_id, sla_severity, due_date)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_escalation_plans (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        escalation_status TEXT NOT NULL,
        escalation_severity TEXT NOT NULL,
        due_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_escalation_plans_status
        ON atlas_compliance_escalation_plans (organization_id, team_workspace_id, escalation_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_escalation_plans_due
        ON atlas_compliance_escalation_plans (organization_id, escalation_severity, due_date)`,
    ]),
  }),
  Object.freeze({
    id: '202607100017_phase37_compliance_governance_schedule',
    description: 'Phase 37 compliance review calendar, attestation renewal, and governance readout persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_review_calendar_items (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        item_type TEXT NOT NULL,
        item_status TEXT NOT NULL,
        due_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_calendar_status
        ON atlas_compliance_review_calendar_items (organization_id, team_workspace_id, item_status, due_date)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_attestation_renewals (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        renewal_status TEXT NOT NULL,
        renewal_priority TEXT NOT NULL,
        due_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_attestation_renewals_status
        ON atlas_compliance_attestation_renewals (organization_id, team_workspace_id, renewal_status, due_date)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_governance_readouts (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        readout_status TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_governance_readouts_status
        ON atlas_compliance_governance_readouts (organization_id, team_workspace_id, readout_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607100018_phase38_compliance_audit_external_review',
    description: 'Phase 38 compliance audit readiness, external review planning, and governance decision persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_audit_readiness_packages (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        readiness_status TEXT NOT NULL,
        completeness_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_audit_readiness_status
        ON atlas_compliance_audit_readiness_packages (organization_id, team_workspace_id, readiness_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_external_review_requests (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        request_status TEXT NOT NULL,
        request_type TEXT NOT NULL,
        due_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_external_reviews_status
        ON atlas_compliance_external_review_requests (organization_id, team_workspace_id, request_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_external_reviews_due
        ON atlas_compliance_external_review_requests (organization_id, request_type, due_date)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_governance_decisions (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        decision_status TEXT NOT NULL,
        decision_type TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_governance_decisions_status
        ON atlas_compliance_governance_decisions (organization_id, team_workspace_id, decision_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607100019_phase39_compliance_records_exam_board',
    description: 'Phase 39 compliance record retention, exam readiness, and board packet persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_record_retention_reviews (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        retention_domain TEXT NOT NULL,
        review_status TEXT NOT NULL,
        review_due_at TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_record_retention_status
        ON atlas_compliance_record_retention_reviews (organization_id, team_workspace_id, review_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_record_retention_due
        ON atlas_compliance_record_retention_reviews (organization_id, retention_domain, review_due_at)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_exam_readiness_evaluations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        readiness_status TEXT NOT NULL,
        readiness_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_exam_readiness_status
        ON atlas_compliance_exam_readiness_evaluations (organization_id, team_workspace_id, readiness_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_board_packets (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        packet_status TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_board_packets_status
        ON atlas_compliance_board_packets (organization_id, team_workspace_id, packet_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607110020_phase40_compliance_meeting_program_health',
    description: 'Phase 40 compliance meeting minutes, governance action item, and program health persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_meeting_minutes (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        minutes_status TEXT NOT NULL,
        meeting_type TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_meeting_minutes_status
        ON atlas_compliance_meeting_minutes (organization_id, team_workspace_id, minutes_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_governance_action_items (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        action_status TEXT NOT NULL,
        action_priority TEXT NOT NULL,
        due_date TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_action_items_status
        ON atlas_compliance_governance_action_items (organization_id, team_workspace_id, action_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_action_items_priority
        ON atlas_compliance_governance_action_items (organization_id, action_priority, due_date)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_program_health_evaluations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        health_status TEXT NOT NULL,
        health_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_program_health_status
        ON atlas_compliance_program_health_evaluations (organization_id, team_workspace_id, health_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607110021_phase41_compliance_executive_reporting',
    description: 'Phase 41 compliance metrics snapshot, executive summary, and executive dashboard persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_metrics_snapshots (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        snapshot_status TEXT NOT NULL,
        health_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_metrics_snapshots_status
        ON atlas_compliance_metrics_snapshots (organization_id, team_workspace_id, snapshot_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_executive_summaries (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        summary_status TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_executive_summaries_status
        ON atlas_compliance_executive_summaries (organization_id, team_workspace_id, summary_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_executive_dashboards (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        dashboard_status TEXT NOT NULL,
        dashboard_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_executive_dashboards_status
        ON atlas_compliance_executive_dashboards (organization_id, team_workspace_id, dashboard_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607110022_phase42_compliance_trend_forecast_maturity',
    description: 'Phase 42 compliance trend analytics, risk forecast, and maturity assessment persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_trend_analytics (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        trend_status TEXT NOT NULL,
        trend_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_trend_analytics_status
        ON atlas_compliance_trend_analytics (organization_id, team_workspace_id, trend_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_risk_forecasts (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        forecast_status TEXT NOT NULL,
        forecast_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_risk_forecasts_status
        ON atlas_compliance_risk_forecasts (organization_id, team_workspace_id, forecast_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_maturity_assessments (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        maturity_level TEXT NOT NULL,
        maturity_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_maturity_assessments_level
        ON atlas_compliance_maturity_assessments (organization_id, team_workspace_id, maturity_level, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607110023_phase43_compliance_planning_analytics',
    description: 'Phase 43 compliance benchmark comparison, scenario planning, and resource planning persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_benchmark_comparisons (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        benchmark_status TEXT NOT NULL,
        benchmark_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_benchmark_comparisons_status
        ON atlas_compliance_benchmark_comparisons (organization_id, team_workspace_id, benchmark_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_scenario_plans (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        scenario_status TEXT NOT NULL,
        scenario_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_scenario_plans_status
        ON atlas_compliance_scenario_plans (organization_id, team_workspace_id, scenario_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_resource_plans (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        resource_status TEXT NOT NULL,
        resource_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_resource_plans_status
        ON atlas_compliance_resource_plans (organization_id, team_workspace_id, resource_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607110024_phase44_compliance_operational_readiness',
    description: 'Phase 44 compliance training, third-party oversight, and continuity readiness persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_training_readiness (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        training_status TEXT NOT NULL,
        training_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_training_readiness_status
        ON atlas_compliance_training_readiness (organization_id, team_workspace_id, training_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_third_party_oversight (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        oversight_status TEXT NOT NULL,
        oversight_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_third_party_oversight_status
        ON atlas_compliance_third_party_oversight (organization_id, team_workspace_id, oversight_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_continuity_readiness (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        continuity_status TEXT NOT NULL,
        continuity_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_continuity_readiness_status
        ON atlas_compliance_continuity_readiness (organization_id, team_workspace_id, continuity_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607110025_phase45_compliance_regulatory_change_management',
    description: 'Phase 45 compliance regulatory change intake, impact assessment, and implementation planning persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_regulatory_change_intake (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        change_status TEXT NOT NULL,
        change_priority_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_regulatory_change_intake_status
        ON atlas_compliance_regulatory_change_intake (organization_id, team_workspace_id, change_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_change_impact_assessments (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        impact_status TEXT NOT NULL,
        impact_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_change_impact_assessments_status
        ON atlas_compliance_change_impact_assessments (organization_id, team_workspace_id, impact_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_implementation_plans (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        implementation_status TEXT NOT NULL,
        implementation_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_implementation_plans_status
        ON atlas_compliance_implementation_plans (organization_id, team_workspace_id, implementation_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607120026_phase46_compliance_change_followthrough',
    description: 'Phase 46 compliance implementation progress, change verification, and closure readiness persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_implementation_progress (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        progress_status TEXT NOT NULL,
        progress_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_implementation_progress_status
        ON atlas_compliance_implementation_progress (organization_id, team_workspace_id, progress_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_change_verifications (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        verification_status TEXT NOT NULL,
        verification_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_change_verifications_status
        ON atlas_compliance_change_verifications (organization_id, team_workspace_id, verification_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_change_closure_readiness (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        closure_status TEXT NOT NULL,
        closure_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_change_closure_readiness_status
        ON atlas_compliance_change_closure_readiness (organization_id, team_workspace_id, closure_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607120027_phase47_compliance_change_governance_learning',
    description: 'Phase 47 compliance post-implementation review, lessons learned, and change governance summary persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_post_implementation_reviews (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        review_status TEXT NOT NULL,
        review_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_post_implementation_reviews_status
        ON atlas_compliance_post_implementation_reviews (organization_id, team_workspace_id, review_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_lessons_learned (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        lesson_status TEXT NOT NULL,
        lesson_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_lessons_learned_status
        ON atlas_compliance_lessons_learned (organization_id, team_workspace_id, lesson_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_change_governance_summaries (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        governance_status TEXT NOT NULL,
        governance_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_change_governance_summaries_status
        ON atlas_compliance_change_governance_summaries (organization_id, team_workspace_id, governance_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607120028_phase48_compliance_improvement_adoption',
    description: 'Phase 48 compliance improvement opportunity and adoption readiness persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_improvement_opportunities (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        opportunity_status TEXT NOT NULL,
        opportunity_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_improvement_opportunities_status
        ON atlas_compliance_improvement_opportunities (organization_id, team_workspace_id, opportunity_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_adoption_readiness (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        adoption_status TEXT NOT NULL,
        adoption_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_adoption_readiness_status
        ON atlas_compliance_adoption_readiness (organization_id, team_workspace_id, adoption_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130029_phase49_compliance_improvement_backlog_monitoring',
    description: 'Phase 49 compliance improvement backlog and adoption monitoring persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_improvement_backlog_items (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        backlog_status TEXT NOT NULL,
        backlog_priority TEXT NOT NULL,
        backlog_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_improvement_backlog_status
        ON atlas_compliance_improvement_backlog_items (organization_id, team_workspace_id, backlog_status, backlog_priority, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_adoption_monitoring (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        monitoring_status TEXT NOT NULL,
        monitoring_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_adoption_monitoring_status
        ON atlas_compliance_adoption_monitoring (organization_id, team_workspace_id, monitoring_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130030_phase50_compliance_outcome_benefit',
    description: 'Phase 50 compliance improvement outcome review and benefit realization persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_improvement_outcome_reviews (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        outcome_status TEXT NOT NULL,
        outcome_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_improvement_outcome_reviews_status
        ON atlas_compliance_improvement_outcome_reviews (organization_id, team_workspace_id, outcome_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_benefit_realizations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        benefit_status TEXT NOT NULL,
        benefit_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_benefit_realizations_status
        ON atlas_compliance_benefit_realizations (organization_id, team_workspace_id, benefit_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130031_phase51_compliance_continuous_optimization',
    description: 'Phase 51 compliance continuous improvement program and optimization roadmap persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_continuous_improvement_programs (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        program_status TEXT NOT NULL,
        program_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_continuous_improvement_programs_status
        ON atlas_compliance_continuous_improvement_programs (organization_id, team_workspace_id, program_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_optimization_roadmaps (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        roadmap_status TEXT NOT NULL,
        roadmap_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_optimization_roadmaps_status
        ON atlas_compliance_optimization_roadmaps (organization_id, team_workspace_id, roadmap_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130032_phase52_compliance_strategic_planning',
    description: 'Phase 52 compliance strategic initiative portfolio and executive strategy plan persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_strategic_initiative_portfolios (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        initiative_status TEXT NOT NULL,
        initiative_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_strategic_initiative_portfolios_status
        ON atlas_compliance_strategic_initiative_portfolios (organization_id, team_workspace_id, initiative_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_executive_strategy_plans (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        strategy_status TEXT NOT NULL,
        strategy_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_executive_strategy_plans_status
        ON atlas_compliance_executive_strategy_plans (organization_id, team_workspace_id, strategy_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130033_phase53_compliance_strategic_execution',
    description: 'Phase 53 compliance strategic milestone planning and KPI tracking persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_strategic_milestone_plans (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        milestone_status TEXT NOT NULL,
        milestone_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_strategic_milestone_plans_status
        ON atlas_compliance_strategic_milestone_plans (organization_id, team_workspace_id, milestone_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_strategic_kpi_evaluations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        kpi_status TEXT NOT NULL,
        kpi_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_strategic_kpi_evaluations_status
        ON atlas_compliance_strategic_kpi_evaluations (organization_id, team_workspace_id, kpi_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130034_phase54_compliance_strategic_alignment_communication',
    description: 'Phase 54 compliance strategic stakeholder alignment and communication planning persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_strategic_stakeholder_alignments (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        alignment_status TEXT NOT NULL,
        alignment_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_strategic_stakeholder_alignments_status
        ON atlas_compliance_strategic_stakeholder_alignments (organization_id, team_workspace_id, alignment_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_strategic_communication_plans (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        communication_status TEXT NOT NULL,
        communication_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_strategic_communication_plans_status
        ON atlas_compliance_strategic_communication_plans (organization_id, team_workspace_id, communication_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130035_phase55_compliance_strategic_feedback_effectiveness',
    description: 'Phase 55 compliance strategic feedback intake and communication effectiveness persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_strategic_feedback_intake (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        feedback_status TEXT NOT NULL,
        feedback_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_strategic_feedback_intake_status
        ON atlas_compliance_strategic_feedback_intake (organization_id, team_workspace_id, feedback_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_strategic_communication_effectiveness (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        effectiveness_status TEXT NOT NULL,
        effectiveness_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_strategic_communication_effectiveness_status
        ON atlas_compliance_strategic_communication_effectiveness (organization_id, team_workspace_id, effectiveness_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130036_phase56_compliance_strategic_refinement_adaptation',
    description: 'Phase 56 compliance strategic refinement backlog and adaptation readiness persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_strategic_refinement_backlog (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        refinement_status TEXT NOT NULL,
        refinement_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_strategic_refinement_backlog_status
        ON atlas_compliance_strategic_refinement_backlog (organization_id, team_workspace_id, refinement_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_strategic_adaptation_readiness (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        adaptation_status TEXT NOT NULL,
        adaptation_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_strategic_adaptation_readiness_status
        ON atlas_compliance_strategic_adaptation_readiness (organization_id, team_workspace_id, adaptation_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130037_phase57_compliance_strategic_outcome_learning',
    description: 'Phase 57 compliance strategic outcome review and learning summary persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_strategic_outcome_reviews (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        outcome_status TEXT NOT NULL,
        outcome_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_strategic_outcome_reviews_status
        ON atlas_compliance_strategic_outcome_reviews (organization_id, team_workspace_id, outcome_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_strategic_learning_summaries (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        learning_status TEXT NOT NULL,
        learning_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_strategic_learning_summaries_status
        ON atlas_compliance_strategic_learning_summaries (organization_id, team_workspace_id, learning_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130038_phase58_compliance_strategic_knowledge_archive',
    description: 'Phase 58 compliance strategic knowledge base and decision archive persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_compliance_strategic_knowledge_base (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        knowledge_status TEXT NOT NULL,
        knowledge_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_strategic_knowledge_base_status
        ON atlas_compliance_strategic_knowledge_base (organization_id, team_workspace_id, knowledge_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_compliance_strategic_decision_archives (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        archive_status TEXT NOT NULL,
        archive_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_compliance_strategic_decision_archives_status
        ON atlas_compliance_strategic_decision_archives (organization_id, team_workspace_id, archive_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130039_phase59_ai_governance_explainability',
    description: 'Phase 59 AI decision governance readiness and explainability persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_ai_decision_governance_readiness (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        governance_status TEXT NOT NULL,
        governance_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_decision_governance_readiness_status
        ON atlas_ai_decision_governance_readiness (organization_id, team_workspace_id, governance_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_ai_decision_explainability_records (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        explainability_status TEXT NOT NULL,
        explainability_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_decision_explainability_records_status
        ON atlas_ai_decision_explainability_records (organization_id, team_workspace_id, explainability_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130040_phase60_ai_trading_copilot',
    description: 'Phase 60 AI trading copilot context and response persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_ai_trading_copilot_contexts (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        context_status TEXT NOT NULL,
        context_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_trading_copilot_contexts_status
        ON atlas_ai_trading_copilot_contexts (organization_id, team_workspace_id, context_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_ai_trading_copilot_responses (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        response_status TEXT NOT NULL,
        response_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_trading_copilot_responses_status
        ON atlas_ai_trading_copilot_responses (organization_id, team_workspace_id, response_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130041_phase61_ai_trading_copilot_explanations_insights',
    description: 'Phase 61 AI trading copilot trade signal explanations and portfolio insights persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_ai_trading_copilot_trade_signal_explanations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        explanation_status TEXT NOT NULL,
        explanation_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_trading_copilot_trade_signal_explanations_status
        ON atlas_ai_trading_copilot_trade_signal_explanations (organization_id, team_workspace_id, explanation_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_ai_trading_copilot_portfolio_insights (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        insight_status TEXT NOT NULL,
        insight_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_trading_copilot_portfolio_insights_status
        ON atlas_ai_trading_copilot_portfolio_insights (organization_id, team_workspace_id, insight_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130042_phase62_ai_trading_copilot_conversation_workflow',
    description: 'Phase 62 AI trading copilot conversation and workflow assistance persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_ai_trading_copilot_conversations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        conversation_status TEXT NOT NULL,
        conversation_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_trading_copilot_conversations_status
        ON atlas_ai_trading_copilot_conversations (organization_id, team_workspace_id, conversation_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_ai_trading_copilot_workflow_assistance (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        workflow_status TEXT NOT NULL,
        workflow_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_trading_copilot_workflow_assistance_status
        ON atlas_ai_trading_copilot_workflow_assistance (organization_id, team_workspace_id, workflow_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130043_phase63_institutional_charting_foundation',
    description: 'Phase 63 institutional chart workspace and multi-chart layout persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_institutional_chart_workspaces (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        workspace_status TEXT NOT NULL,
        workspace_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_institutional_chart_workspaces_status
        ON atlas_institutional_chart_workspaces (organization_id, team_workspace_id, workspace_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_institutional_chart_layouts (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        layout_status TEXT NOT NULL,
        layout_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_institutional_chart_layouts_status
        ON atlas_institutional_chart_layouts (organization_id, team_workspace_id, layout_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130044_phase64_institutional_charting_interactions_templates',
    description: 'Phase 64 institutional chart drawing, interaction, indicator, and template persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_institutional_chart_drawing_interactions (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        drawing_interaction_status TEXT NOT NULL,
        drawing_interaction_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_institutional_chart_drawing_interactions_status
        ON atlas_institutional_chart_drawing_interactions (organization_id, team_workspace_id, drawing_interaction_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_institutional_chart_indicator_templates (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        indicator_template_status TEXT NOT NULL,
        indicator_template_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_institutional_chart_indicator_templates_status
        ON atlas_institutional_chart_indicator_templates (organization_id, team_workspace_id, indicator_template_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130045_phase65_institutional_charting_management',
    description: 'Phase 65 institutional chart advanced drawing synchronization and indicator watchlist persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_institutional_chart_advanced_drawing_sync (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        advanced_drawing_sync_status TEXT NOT NULL,
        advanced_drawing_sync_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_institutional_chart_advanced_drawing_sync_status
        ON atlas_institutional_chart_advanced_drawing_sync (organization_id, team_workspace_id, advanced_drawing_sync_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_institutional_chart_indicator_watchlists (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        indicator_watchlist_status TEXT NOT NULL,
        indicator_watchlist_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_institutional_chart_indicator_watchlists_status
        ON atlas_institutional_chart_indicator_watchlists (organization_id, team_workspace_id, indicator_watchlist_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130046_phase66_market_data_platform_foundation',
    description: 'Phase 66 market data normalized contracts and quote/candle cache persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_market_data_contracts (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        contract_status TEXT NOT NULL,
        contract_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_market_data_contracts_status
        ON atlas_market_data_contracts (organization_id, team_workspace_id, contract_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_market_data_cache_snapshots (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        cache_status TEXT NOT NULL,
        cache_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_market_data_cache_snapshots_status
        ON atlas_market_data_cache_snapshots (organization_id, team_workspace_id, cache_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130047_phase67_market_data_streaming_failover',
    description: 'Phase 67 market data streaming architecture and provider failover persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_market_data_streaming_configs (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        streaming_status TEXT NOT NULL,
        streaming_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_market_data_streaming_configs_status
        ON atlas_market_data_streaming_configs (organization_id, team_workspace_id, streaming_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_market_data_provider_failover (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        failover_status TEXT NOT NULL,
        failover_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_market_data_provider_failover_status
        ON atlas_market_data_provider_failover (organization_id, team_workspace_id, failover_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130048_phase67cde_market_data_reliability',
    description: 'Phase 67C-E market data streaming session and freshness gap recovery persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_market_data_streaming_sessions (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        session_status TEXT NOT NULL,
        session_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_market_data_streaming_sessions_status
        ON atlas_market_data_streaming_sessions (organization_id, team_workspace_id, session_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_market_data_gap_recovery (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        recovery_status TEXT NOT NULL,
        recovery_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_market_data_gap_recovery_status
        ON atlas_market_data_gap_recovery (organization_id, team_workspace_id, recovery_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130049_phase67fgh_market_data_websocket_routing',
    description: 'Phase 67F-H market data WebSocket adapter and streaming event routing persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_market_data_websocket_adapters (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        adapter_status TEXT NOT NULL,
        adapter_score NUMERIC,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_market_data_websocket_adapters_status
        ON atlas_market_data_websocket_adapters (organization_id, team_workspace_id, adapter_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_market_data_streaming_event_routes (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        routing_status TEXT NOT NULL,
        event_fingerprint TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_market_data_streaming_event_routes_status
        ON atlas_market_data_streaming_event_routes (organization_id, team_workspace_id, routing_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_market_data_streaming_event_routes_fingerprint
        ON atlas_market_data_streaming_event_routes (organization_id, team_workspace_id, event_fingerprint)`,
    ]),
  }),
  Object.freeze({
    id: '202607130050_phase68_realtime_scanner_signal_alerts',
    description: 'Phase 68A-C real-time scanner, signal evaluation, and alert pipeline persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_realtime_scanner_subscriptions (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        scanner_status TEXT NOT NULL,
        symbol TEXT,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_realtime_scanner_subscriptions_status
        ON atlas_realtime_scanner_subscriptions (organization_id, team_workspace_id, scanner_status, symbol, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_realtime_signal_evaluations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        signal_status TEXT NOT NULL,
        symbol TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_realtime_signal_evaluations_status
        ON atlas_realtime_signal_evaluations (organization_id, team_workspace_id, signal_status, symbol, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_realtime_alerts (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        alert_status TEXT NOT NULL,
        severity TEXT NOT NULL,
        symbol TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_realtime_alerts_status
        ON atlas_realtime_alerts (organization_id, team_workspace_id, alert_status, symbol, created_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130051_phase69_realtime_paper_execution',
    description: 'Phase 69A-C real-time paper decision, trade preparation, and simulated execution persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_realtime_paper_decisions (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        decision_status TEXT NOT NULL,
        symbol TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_realtime_paper_decisions_status
        ON atlas_realtime_paper_decisions (organization_id, team_workspace_id, decision_status, symbol, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_realtime_prepared_trades (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        preparation_status TEXT NOT NULL,
        symbol TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_realtime_prepared_trades_status
        ON atlas_realtime_prepared_trades (organization_id, team_workspace_id, preparation_status, symbol, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_realtime_simulated_executions (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        execution_status TEXT NOT NULL,
        symbol TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_realtime_simulated_executions_status
        ON atlas_realtime_simulated_executions (organization_id, team_workspace_id, execution_status, symbol, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130052_phase69_realtime_portfolio_reconciliation',
    description: 'Phase 69D-E real-time paper portfolio reconciliation and streaming snapshot persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_realtime_portfolio_reconciliations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        reconciliation_status TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_realtime_portfolio_reconciliations_status
        ON atlas_realtime_portfolio_reconciliations (organization_id, team_workspace_id, account_id, reconciliation_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130053_phase70_realtime_paper_operations',
    description: 'Phase 70A-C real-time paper risk, performance, and operations command center persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_realtime_paper_risk_snapshots (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        risk_status TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_realtime_paper_risk_snapshots_status
        ON atlas_realtime_paper_risk_snapshots (organization_id, team_workspace_id, account_id, risk_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_realtime_paper_performance_snapshots (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        performance_status TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_realtime_paper_performance_snapshots_status
        ON atlas_realtime_paper_performance_snapshots (organization_id, team_workspace_id, account_id, performance_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_realtime_paper_operations_snapshots (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        operations_status TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_realtime_paper_operations_snapshots_status
        ON atlas_realtime_paper_operations_snapshots (organization_id, team_workspace_id, operations_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130054_phase71_paper_operations_observability',
    description: 'Phase 71A-C paper operations alerting, incident workflow, and observability snapshot persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_paper_operations_alerts (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        category TEXT NOT NULL,
        severity TEXT NOT NULL,
        status TEXT NOT NULL,
        payload JSONB NOT NULL,
        first_seen_at TIMESTAMPTZ,
        last_seen_at TIMESTAMPTZ,
        resolved_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (organization_id, account_id, fingerprint)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_operations_alerts_tenant_status
        ON atlas_paper_operations_alerts (organization_id, team_workspace_id, account_id, status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_operations_alerts_severity_category
        ON atlas_paper_operations_alerts (organization_id, severity, category, last_seen_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_paper_operations_incidents (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        incident_state TEXT NOT NULL,
        severity TEXT NOT NULL,
        priority TEXT NOT NULL,
        payload JSONB NOT NULL,
        opened_at TIMESTAMPTZ,
        resolved_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_operations_incidents_tenant_state
        ON atlas_paper_operations_incidents (organization_id, team_workspace_id, account_id, incident_state, priority, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_operations_incidents_resolved
        ON atlas_paper_operations_incidents (organization_id, resolved_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_paper_operations_incident_alert_links (
        incident_id TEXT NOT NULL,
        alert_id TEXT NOT NULL,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (incident_id, alert_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_operations_incident_alert_links_tenant
        ON atlas_paper_operations_incident_alert_links (organization_id, team_workspace_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_paper_operations_incident_activity (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        incident_id TEXT NOT NULL,
        activity_type TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_operations_incident_activity_tenant
        ON atlas_paper_operations_incident_activity (organization_id, team_workspace_id, incident_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_paper_operations_observability_snapshots (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        health_status TEXT NOT NULL,
        snapshot_at TIMESTAMPTZ NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_operations_observability_snapshots_tenant
        ON atlas_paper_operations_observability_snapshots (organization_id, team_workspace_id, account_id, health_status, snapshot_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130055_phase72_market_data_scanner_hardening',
    description: 'Phase 72A-C market-data provider resilience, scanner throughput, and combined health snapshots.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_market_data_provider_resilience_snapshots (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        provider_id TEXT,
        circuit_state TEXT NOT NULL,
        health_status TEXT NOT NULL,
        snapshot_at TIMESTAMPTZ NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_market_data_provider_resilience_tenant
        ON atlas_market_data_provider_resilience_snapshots (organization_id, team_workspace_id, account_id, health_status, snapshot_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_market_data_provider_resilience_provider
        ON atlas_market_data_provider_resilience_snapshots (organization_id, provider_id, circuit_state, snapshot_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_scanner_cycle_summaries (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        cycle_status TEXT NOT NULL,
        snapshot_at TIMESTAMPTZ NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_scanner_cycle_summaries_tenant_status
        ON atlas_scanner_cycle_summaries (organization_id, team_workspace_id, account_id, cycle_status, snapshot_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_market_data_scanner_health_snapshots (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        health_status TEXT NOT NULL,
        snapshot_at TIMESTAMPTZ NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_market_data_scanner_health_tenant
        ON atlas_market_data_scanner_health_snapshots (organization_id, team_workspace_id, account_id, health_status, snapshot_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607130056_phase73_paper_reporting_export_audit',
    description: 'Phase 73A-C paper report, export history, and audit report persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_paper_reports (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        report_type TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_reports_tenant_type
        ON atlas_paper_reports (organization_id, team_workspace_id, account_id, report_type, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_paper_report_exports (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        report_type TEXT NOT NULL,
        export_format TEXT NOT NULL,
        filename TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_report_exports_tenant_type
        ON atlas_paper_report_exports (organization_id, team_workspace_id, account_id, report_type, export_format, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_paper_audit_reports (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_audit_reports_tenant
        ON atlas_paper_audit_reports (organization_id, team_workspace_id, account_id, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607160057_phase74_report_jobs_schedules_delivery',
    description: 'Phase 74A-C asynchronous report jobs, schedules, and delivery history.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_paper_report_jobs (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT NOT NULL DEFAULT '',
        account_id TEXT NOT NULL,
        job_type TEXT NOT NULL,
        status TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        lease_owner TEXT,
        lease_expires_at TIMESTAMPTZ,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (organization_id, team_workspace_id, account_id, idempotency_key)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_report_jobs_tenant_status
        ON atlas_paper_report_jobs (organization_id, team_workspace_id, account_id, status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_report_jobs_type_idempotency
        ON atlas_paper_report_jobs (organization_id, account_id, job_type, idempotency_key)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_report_jobs_lease
        ON atlas_paper_report_jobs (status, lease_expires_at)`,
      `CREATE TABLE IF NOT EXISTS atlas_paper_report_schedules (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        status TEXT NOT NULL,
        frequency TEXT NOT NULL,
        next_run_at TIMESTAMPTZ NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_report_schedules_tenant_status
        ON atlas_paper_report_schedules (organization_id, team_workspace_id, account_id, status, next_run_at ASC)`,
      `CREATE TABLE IF NOT EXISTS atlas_paper_report_deliveries (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        status TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        filename TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_report_deliveries_tenant_status
        ON atlas_paper_report_deliveries (organization_id, team_workspace_id, account_id, status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_report_deliveries_expiration
        ON atlas_paper_report_deliveries (organization_id, account_id, expires_at ASC)`,
    ]),
  }),
  Object.freeze({
    id: '202607160058_phase75_report_worker_artifacts',
    description: 'Phase 75A-B worker-backed paper report execution and persisted export artifacts.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_paper_report_worker_runs (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        status TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_report_worker_runs_tenant_status
        ON atlas_paper_report_worker_runs (organization_id, team_workspace_id, account_id, status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_paper_report_artifacts (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        status TEXT NOT NULL,
        format TEXT NOT NULL,
        report_id TEXT,
        export_id TEXT,
        job_id TEXT,
        schedule_id TEXT,
        delivery_id TEXT,
        expires_at TIMESTAMPTZ NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_report_artifacts_tenant_status
        ON atlas_paper_report_artifacts (organization_id, team_workspace_id, account_id, status, format, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_report_artifacts_refs
        ON atlas_paper_report_artifacts (organization_id, account_id, report_id, export_id, job_id, schedule_id, delivery_id)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_report_artifacts_expiration
        ON atlas_paper_report_artifacts (organization_id, account_id, expires_at ASC)`,
      `CREATE TABLE IF NOT EXISTS atlas_paper_report_artifact_downloads (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        artifact_id TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_report_artifact_downloads_tenant
        ON atlas_paper_report_artifact_downloads (organization_id, team_workspace_id, account_id, artifact_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_report_jobs_readiness
        ON atlas_paper_report_jobs (organization_id, team_workspace_id, account_id, status, lease_expires_at, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607160059_phase76_release_readiness_configuration',
    description: 'Phase 76A-B release readiness diagnostics and production configuration validation snapshots.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_release_readiness_diagnostics (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        readiness_status TEXT NOT NULL,
        readiness_score INTEGER NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_readiness_diagnostics_tenant_status
        ON atlas_release_readiness_diagnostics (organization_id, team_workspace_id, account_id, readiness_status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_production_configuration_validations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        validation_status TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_production_configuration_validations_tenant_status
        ON atlas_production_configuration_validations (organization_id, team_workspace_id, account_id, validation_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607160060_phase77_release_candidate_approval_validation',
    description: 'Phase 77A-B release-candidate manifests, approvals, activity, and production run validation.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_release_candidate_manifests (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        manifest_state TEXT NOT NULL,
        git_commit TEXT NOT NULL,
        application_version TEXT NOT NULL,
        checksum TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_candidate_manifests_tenant_state
        ON atlas_release_candidate_manifests (organization_id, team_workspace_id, account_id, manifest_state, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_candidate_manifests_candidate_commit
        ON atlas_release_candidate_manifests (organization_id, release_candidate_id, git_commit, application_version)`,
      `CREATE TABLE IF NOT EXISTS atlas_release_approvals (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        approval_state TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_approvals_tenant_state
        ON atlas_release_approvals (organization_id, team_workspace_id, account_id, release_candidate_id, approval_state, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_approvals_actor
        ON atlas_release_approvals (organization_id, release_candidate_id, actor_id, approval_state)`,
      `CREATE TABLE IF NOT EXISTS atlas_release_approval_activity (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        approval_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        decision TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_approval_activity_tenant
        ON atlas_release_approval_activity (organization_id, team_workspace_id, account_id, release_candidate_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_production_run_validations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        approval_id TEXT,
        validation_state TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_production_run_validations_tenant_state
        ON atlas_production_run_validations (organization_id, team_workspace_id, account_id, release_candidate_id, validation_state, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607160061_phase78_release_certification_runbook',
    description: 'Phase 78A-B release QA certification, runbook snapshots, checklist items, and activity.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_release_qa_certifications (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        certification_state TEXT NOT NULL,
        certification_score INTEGER NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_qa_certifications_tenant_state
        ON atlas_release_qa_certifications (organization_id, team_workspace_id, account_id, release_candidate_id, certification_state, certification_score, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_release_runbooks (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        runbook_version TEXT NOT NULL,
        recovery_readiness_state TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_runbooks_tenant_state
        ON atlas_release_runbooks (organization_id, team_workspace_id, account_id, release_candidate_id, runbook_version, recovery_readiness_state, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_release_runbook_items (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        runbook_version TEXT NOT NULL,
        category TEXT NOT NULL,
        status TEXT NOT NULL,
        required_role TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_runbook_items_tenant_status
        ON atlas_release_runbook_items (organization_id, team_workspace_id, account_id, release_candidate_id, category, status, required_role, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_release_runbook_activity (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        runbook_item_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        status TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_runbook_activity_tenant
        ON atlas_release_runbook_activity (organization_id, team_workspace_id, account_id, release_candidate_id, runbook_item_id, created_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607160062_phase79_release_evidence_attestation_gate',
    description: 'Phase 79A-B release evidence registry, signed attestations, and final release gate snapshots.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_release_evidence (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        certification_id TEXT,
        runbook_id TEXT,
        approval_id TEXT,
        production_run_validation_id TEXT,
        category TEXT NOT NULL,
        source_type TEXT NOT NULL,
        verification_state TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_evidence_tenant_state
        ON atlas_release_evidence (organization_id, team_workspace_id, account_id, release_candidate_id, category, verification_state, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_evidence_fingerprint
        ON atlas_release_evidence (organization_id, account_id, release_candidate_id, fingerprint, verification_state)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_evidence_references
        ON atlas_release_evidence (organization_id, certification_id, runbook_id, approval_id, production_run_validation_id)`,
      `CREATE TABLE IF NOT EXISTS atlas_release_evidence_activity (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        evidence_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        action TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_evidence_activity_tenant
        ON atlas_release_evidence_activity (organization_id, team_workspace_id, account_id, release_candidate_id, evidence_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_release_attestations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        approval_id TEXT,
        certification_id TEXT,
        runbook_id TEXT,
        production_run_validation_id TEXT,
        attestation_state TEXT NOT NULL,
        attestation_checksum TEXT NOT NULL,
        signer_id TEXT,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_attestations_tenant_state
        ON atlas_release_attestations (organization_id, team_workspace_id, account_id, release_candidate_id, attestation_state, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_attestations_checksum_signer
        ON atlas_release_attestations (organization_id, attestation_checksum, signer_id, attestation_state)`,
      `CREATE TABLE IF NOT EXISTS atlas_release_attestation_activity (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        attestation_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        action TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_attestation_activity_tenant
        ON atlas_release_attestation_activity (organization_id, team_workspace_id, account_id, release_candidate_id, attestation_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_release_gate_evaluations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        attestation_id TEXT,
        gate_state TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_gate_evaluations_tenant_state
        ON atlas_release_gate_evaluations (organization_id, team_workspace_id, account_id, release_candidate_id, gate_state, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607170063_phase81_release_acceptance_documentation',
    description: 'Phase 81A-B release acceptance runs, checks, documentation snapshots, and final handoff evaluations.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_release_acceptance_runs (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        suite_type TEXT NOT NULL,
        run_state TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_acceptance_runs_tenant_state
        ON atlas_release_acceptance_runs (organization_id, team_workspace_id, account_id, release_candidate_id, suite_type, run_state, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_acceptance_runs_idempotency
        ON atlas_release_acceptance_runs (organization_id, account_id, release_candidate_id, idempotency_key, run_state)`,
      `CREATE TABLE IF NOT EXISTS atlas_release_acceptance_checks (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        category TEXT NOT NULL,
        check_state TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_acceptance_checks_tenant_state
        ON atlas_release_acceptance_checks (organization_id, team_workspace_id, account_id, release_candidate_id, run_id, category, check_state, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_release_documentation (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        documentation_type TEXT NOT NULL,
        version TEXT NOT NULL,
        documentation_state TEXT NOT NULL,
        checksum TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_documentation_tenant_state
        ON atlas_release_documentation (organization_id, team_workspace_id, account_id, release_candidate_id, documentation_type, documentation_state, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_documentation_checksum
        ON atlas_release_documentation (organization_id, release_candidate_id, version, checksum, documentation_state)`,
      `CREATE TABLE IF NOT EXISTS atlas_release_handoff_evaluations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        handoff_state TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_handoff_evaluations_tenant_state
        ON atlas_release_handoff_evaluations (organization_id, team_workspace_id, account_id, release_candidate_id, handoff_state, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607170064_phase82_release_closure_merge_readiness',
    description: 'Phase 82A-B final release closure, lifecycle activity, and merge-readiness snapshots.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_release_closures (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        version TEXT NOT NULL,
        closure_state TEXT NOT NULL,
        closure_checksum TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        closed_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ,
        superseded_at TIMESTAMPTZ
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_closures_tenant_state
        ON atlas_release_closures (organization_id, team_workspace_id, account_id, release_candidate_id, closure_state, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_closures_checksum
        ON atlas_release_closures (organization_id, release_candidate_id, version, closure_checksum, closure_state)`,
      `CREATE TABLE IF NOT EXISTS atlas_release_closure_activity (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        closure_id TEXT NOT NULL,
        actor_id TEXT,
        action TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_release_closure_activity_tenant
        ON atlas_release_closure_activity (organization_id, team_workspace_id, account_id, release_candidate_id, closure_id, action, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_merge_readiness_snapshots (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        release_candidate_id TEXT NOT NULL,
        version TEXT NOT NULL,
        commit_sha TEXT NOT NULL,
        merge_recommendation TEXT NOT NULL,
        checksum TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_merge_readiness_tenant_recommendation
        ON atlas_merge_readiness_snapshots (organization_id, team_workspace_id, account_id, release_candidate_id, merge_recommendation, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_merge_readiness_version_commit
        ON atlas_merge_readiness_snapshots (organization_id, version, commit_sha, checksum)`,
    ]),
  }),
  Object.freeze({
    id: '202607170065_phase83_atlas_ai_copilot_foundation',
    description: 'Phase 83A-B Atlas AI gateway, provider health, sessions, bounded history, and Copilot persistence.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_ai_sessions (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        session_state TEXT NOT NULL,
        context_fingerprint TEXT,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        expires_at TIMESTAMPTZ
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_sessions_tenant_user
        ON atlas_ai_sessions (organization_id, team_workspace_id, account_id, user_id, session_state, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_ai_requests (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        request_category TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        status TEXT NOT NULL,
        context_fingerprint TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_requests_tenant_history
        ON atlas_ai_requests (organization_id, team_workspace_id, account_id, user_id, session_id, request_category, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_requests_provider_status
        ON atlas_ai_requests (organization_id, provider, model, status, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_requests_context
        ON atlas_ai_requests (organization_id, account_id, context_fingerprint, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_ai_responses (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        response_state TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_responses_request
        ON atlas_ai_responses (organization_id, team_workspace_id, account_id, request_id, response_state, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS atlas_ai_provider_health (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT,
        status TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_provider_health_tenant
        ON atlas_ai_provider_health (organization_id, team_workspace_id, account_id, provider, model, status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607170066_phase84a_opportunity_analysis_history',
    description: 'Phase 84A bounded opportunity analysis history persistence with tenant-scoped indexes.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_ai_opportunity_analysis_history (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        analysis_category TEXT NOT NULL,
        market_data_as_of TIMESTAMPTZ,
        candidate_fingerprints JSONB NOT NULL,
        deterministic_baseline_ranks JSONB NOT NULL,
        advisory_ranking JSONB NOT NULL,
        excluded_candidates JSONB NOT NULL,
        no_trade_recommended BOOLEAN NOT NULL DEFAULT FALSE,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        prompt_version TEXT NOT NULL,
        context_fingerprint TEXT NOT NULL,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        usage_estimate JSONB NOT NULL,
        status TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        expires_at TIMESTAMPTZ
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_opportunity_history_tenant
        ON atlas_ai_opportunity_analysis_history (organization_id, team_workspace_id, account_id, user_id, analysis_category, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_opportunity_history_provider_model
        ON atlas_ai_opportunity_analysis_history (organization_id, provider, model, status, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_opportunity_history_context
        ON atlas_ai_opportunity_analysis_history (organization_id, account_id, context_fingerprint, created_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607200067_phase87_opportunity_ranking_review',
    description: 'Phase 87 opportunity ranking, explainability, review state, and history filter metadata.',
    statements: Object.freeze([
      `ALTER TABLE atlas_ai_opportunity_analysis_history
        ADD COLUMN IF NOT EXISTS timeframe TEXT`,
      `ALTER TABLE atlas_ai_opportunity_analysis_history
        ADD COLUMN IF NOT EXISTS symbol TEXT`,
      `ALTER TABLE atlas_ai_opportunity_analysis_history
        ADD COLUMN IF NOT EXISTS ranking_tier TEXT`,
      `ALTER TABLE atlas_ai_opportunity_analysis_history
        ADD COLUMN IF NOT EXISTS review_state TEXT NOT NULL DEFAULT 'new'`,
      `ALTER TABLE atlas_ai_opportunity_analysis_history
        ADD COLUMN IF NOT EXISTS review_feedback TEXT`,
      `ALTER TABLE atlas_ai_opportunity_analysis_history
        ADD COLUMN IF NOT EXISTS review_note TEXT`,
      `ALTER TABLE atlas_ai_opportunity_analysis_history
        ADD COLUMN IF NOT EXISTS reviewed_by_user_id TEXT`,
      `ALTER TABLE atlas_ai_opportunity_analysis_history
        ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_opportunity_history_filters
        ON atlas_ai_opportunity_analysis_history (organization_id, team_workspace_id, account_id, user_id, symbol, analysis_category, timeframe, review_state, ranking_tier, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_opportunity_history_review
        ON atlas_ai_opportunity_analysis_history (organization_id, team_workspace_id, account_id, user_id, review_state, reviewed_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202607200068_phase88_portfolio_intelligence_snapshots',
    description: 'Phase 88 bounded portfolio intelligence snapshots with tenant-scoped history filters.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_ai_portfolio_intelligence_snapshots (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT,
        account_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        portfolio_score NUMERIC NOT NULL DEFAULT 0,
        risk_tier TEXT NOT NULL,
        category TEXT NOT NULL,
        symbols JSONB NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        expires_at TIMESTAMPTZ
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_portfolio_intelligence_tenant
        ON atlas_ai_portfolio_intelligence_snapshots (organization_id, team_workspace_id, account_id, user_id, category, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_portfolio_intelligence_score
        ON atlas_ai_portfolio_intelligence_snapshots (organization_id, account_id, risk_tier, portfolio_score, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_ai_portfolio_intelligence_symbols
        ON atlas_ai_portfolio_intelligence_snapshots USING GIN (symbols)`,
    ]),
  }),
  Object.freeze({
    id: '202608130069_pi3_transactional_paper_account_ledger',
    description: 'PI.3 canonical paper accounts, immutable executions, and account-scoped position projections.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_paper_accounts (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT NOT NULL DEFAULT '',
        account_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        cash NUMERIC NOT NULL,
        buying_power NUMERIC NOT NULL,
        equity NUMERIC NOT NULL,
        realized_pnl NUMERIC NOT NULL DEFAULT 0,
        revision BIGINT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (organization_id, team_workspace_id, account_id, user_id),
        CHECK (cash >= 0),
        CHECK (buying_power >= 0)
      )`,
      `CREATE TABLE IF NOT EXISTS atlas_paper_positions (
        id TEXT PRIMARY KEY,
        account_record_id TEXT NOT NULL REFERENCES atlas_paper_accounts(id),
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT NOT NULL DEFAULT '',
        account_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        asset_type TEXT NOT NULL,
        side TEXT NOT NULL,
        quantity NUMERIC NOT NULL,
        average_cost NUMERIC NOT NULL,
        current_price NUMERIC NOT NULL,
        realized_pnl NUMERIC NOT NULL DEFAULT 0,
        originating_candidate_id TEXT,
        originating_evaluation_id TEXT,
        originating_intent_fingerprint TEXT,
        strategy_id TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        revision BIGINT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (account_record_id, symbol, asset_type, side),
        CHECK (quantity >= 0),
        CHECK (status IN ('open','closed'))
      )`,
      `CREATE TABLE IF NOT EXISTS atlas_paper_executions (
        id TEXT PRIMARY KEY,
        account_record_id TEXT NOT NULL REFERENCES atlas_paper_accounts(id),
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT NOT NULL DEFAULT '',
        account_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        position_id TEXT NOT NULL,
        execution_type TEXT NOT NULL,
        idempotency_fingerprint TEXT NOT NULL,
        candidate_id TEXT,
        evaluation_id TEXT,
        execution_intent_id TEXT,
        strategy_id TEXT,
        symbol TEXT NOT NULL,
        asset_type TEXT NOT NULL,
        side TEXT NOT NULL,
        quantity NUMERIC NOT NULL,
        fill_price NUMERIC NOT NULL,
        fees NUMERIC NOT NULL DEFAULT 0,
        slippage_bps NUMERIC NOT NULL DEFAULT 0,
        cash_impact NUMERIC NOT NULL,
        realized_pnl_delta NUMERIC NOT NULL DEFAULT 0,
        evidence_timestamp TIMESTAMPTZ,
        engine_version TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (account_record_id, idempotency_fingerprint),
        CHECK (execution_type IN ('entry','reduction','close')),
        CHECK (quantity > 0)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_accounts_tenant
        ON atlas_paper_accounts (organization_id, team_workspace_id, account_id, user_id)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_positions_tenant_status
        ON atlas_paper_positions (organization_id, team_workspace_id, account_id, user_id, status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_executions_tenant_time
        ON atlas_paper_executions (organization_id, team_workspace_id, account_id, user_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_executions_position
        ON atlas_paper_executions (account_record_id, position_id, created_at ASC)`,
    ]),
  }),
  Object.freeze({
    id: '202608130070_pi4_durable_workspace_definitions',
    description: 'PI.4 account and user scoping for durable scanner and alert definitions.',
    statements: Object.freeze([
      `ALTER TABLE atlas_realtime_scanner_subscriptions ADD COLUMN IF NOT EXISTS account_id TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE atlas_realtime_scanner_subscriptions ADD COLUMN IF NOT EXISTS user_id TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE atlas_realtime_alerts ADD COLUMN IF NOT EXISTS account_id TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE atlas_realtime_alerts ADD COLUMN IF NOT EXISTS user_id TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_realtime_scanners_scope
        ON atlas_realtime_scanner_subscriptions (organization_id, team_workspace_id, account_id, user_id, scanner_status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_realtime_alerts_scope
        ON atlas_realtime_alerts (organization_id, team_workspace_id, account_id, user_id, alert_status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202609110001_governed_review_preparations',
    description: 'Governed strategy review preparation durable state with idempotency, expiry, and tenant scoping.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_governed_review_preparations (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES atlas_users(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('pending','running','completed','failed','expired')),
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        attempt INT NOT NULL DEFAULT 0,
        claim_token TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_governed_review_preparations_tenant
        ON atlas_governed_review_preparations (organization_id, user_id, status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_governed_review_preparations_expires
        ON atlas_governed_review_preparations (expires_at)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_atlas_governed_review_preparations_active_unique
        ON atlas_governed_review_preparations (organization_id, user_id)
        WHERE status IN ('pending', 'running')`,
    ]),
  }),
  Object.freeze({
    id: '202609120001_governed_review_preparations_team_workspace',
    description: 'Add team_workspace_id column to governed review preparations for tenant scoping.',
    statements: Object.freeze([
      `ALTER TABLE atlas_governed_review_preparations ADD COLUMN IF NOT EXISTS team_workspace_id TEXT`,
    ]),
  }),
  Object.freeze({
    id: '202609120002_governed_review_preparations_physical_lifecycle_contract',
    description: 'Harden governed review preparation physical lifecycle columns used by expiry and atomic claims.',
    statements: Object.freeze([
      `ALTER TABLE atlas_governed_review_preparations
        ALTER COLUMN created_at SET DEFAULT NOW()`,
      `ALTER TABLE atlas_governed_review_preparations
        ALTER COLUMN updated_at SET DEFAULT NOW()`,
      `ALTER TABLE atlas_governed_review_preparations
        ALTER COLUMN attempt SET DEFAULT 0`,
      `DROP INDEX IF EXISTS idx_atlas_governed_review_preparations_active_unique`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_atlas_governed_review_preparations_active_unique
        ON atlas_governed_review_preparations
          (organization_id, user_id, COALESCE(team_workspace_id, ''))
        WHERE status IN ('pending', 'running')`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_governed_review_preparations_scope_lifecycle
        ON atlas_governed_review_preparations
          (organization_id, team_workspace_id, user_id, status, updated_at DESC)`,
    ]),
  }),
  Object.freeze({
    id: '202609230001_canonical_paper_position_valuation_risk_state',
    description: 'Add authoritative mark evidence and explicit deterministic open-risk state to canonical paper positions.',
    statements: Object.freeze([
      `ALTER TABLE atlas_paper_positions
        ADD COLUMN IF NOT EXISTS mark_evidence_timestamp TIMESTAMPTZ`,
      `ALTER TABLE atlas_paper_positions
        ADD COLUMN IF NOT EXISTS risk_state JSONB`,
    ]),
  }),
  Object.freeze({
    id: '202609260001_durable_paper_risk_latch',
    description: 'Add the durable account-scoped PAPER risk latch and append-only human action audit.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_paper_risk_latches (
        account_record_id TEXT PRIMARY KEY REFERENCES atlas_paper_accounts(id),
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT NOT NULL DEFAULT '',
        account_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        latch_state TEXT NOT NULL,
        reason TEXT NOT NULL,
        changed_by_user_id TEXT NOT NULL,
        changed_by_role TEXT NOT NULL,
        revision BIGINT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (organization_id, team_workspace_id, account_id, user_id),
        CHECK (latch_state IN ('CLEAR','BLOCKED')),
        CHECK (length(trim(reason)) > 0)
      )`,
      `CREATE TABLE IF NOT EXISTS atlas_paper_risk_latch_audit (
        id TEXT PRIMARY KEY,
        account_record_id TEXT NOT NULL REFERENCES atlas_paper_accounts(id),
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT NOT NULL DEFAULT '',
        account_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        action TEXT NOT NULL,
        previous_state TEXT NOT NULL,
        next_state TEXT NOT NULL,
        reason TEXT NOT NULL,
        actor_user_id TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        latch_revision BIGINT NOT NULL,
        evidence JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        CHECK (action IN ('KILL','RESET')),
        CHECK (previous_state IN ('CLEAR','BLOCKED','MISSING')),
        CHECK (next_state IN ('CLEAR','BLOCKED')),
        CHECK (length(trim(reason)) > 0)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_risk_latch_audit_scope_time
        ON atlas_paper_risk_latch_audit
          (organization_id, team_workspace_id, account_id, user_id, created_at DESC)`,
      `INSERT INTO atlas_paper_risk_latches
        (account_record_id,organization_id,team_workspace_id,account_id,user_id,latch_state,reason,changed_by_user_id,changed_by_role,revision,created_at,updated_at)
       SELECT id,organization_id,team_workspace_id,account_id,user_id,'CLEAR','phase2_latch_migration_initialization','system','system',0,NOW(),NOW()
       FROM atlas_paper_accounts
       ON CONFLICT DO NOTHING`,
      `CREATE OR REPLACE FUNCTION atlas_reject_paper_risk_latch_audit_mutation()
       RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         RAISE EXCEPTION 'paper risk latch audit is append-only';
       END;
       $$`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_trigger
           WHERE tgname='atlas_paper_risk_latch_audit_append_only'
             AND tgrelid='atlas_paper_risk_latch_audit'::regclass
         ) THEN
           CREATE TRIGGER atlas_paper_risk_latch_audit_append_only
             BEFORE UPDATE OR DELETE ON atlas_paper_risk_latch_audit
             FOR EACH ROW EXECUTE FUNCTION atlas_reject_paper_risk_latch_audit_mutation();
         END IF;
      END;
       $$`,
    ]),
  }),
  Object.freeze({
    id: '202609260002_paper_accounting_origin_evidence',
    description: 'Add immutable PAPER accounting-origin, external-funding, and execution cash-revision evidence without fabricating legacy origins.',
    statements: Object.freeze([
      `ALTER TABLE atlas_paper_accounts
        ADD COLUMN IF NOT EXISTS accounting_origin_id TEXT`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_atlas_paper_accounts_accounting_origin
        ON atlas_paper_accounts (accounting_origin_id)
        WHERE accounting_origin_id IS NOT NULL`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_atlas_paper_accounts_record_scope
        ON atlas_paper_accounts (id, organization_id, team_workspace_id, account_id, user_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_atlas_paper_executions_record_account
        ON atlas_paper_executions (id, account_record_id)`,
      `CREATE OR REPLACE FUNCTION atlas_reject_paper_accounting_origin_mutation()
       RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.accounting_origin_id IS DISTINCT FROM OLD.accounting_origin_id THEN
           RAISE EXCEPTION 'paper accounting origin identity is immutable';
         END IF;
         RETURN NEW;
       END;
       $$`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_trigger
           WHERE tgname='atlas_paper_accounting_origin_immutable'
             AND tgrelid='atlas_paper_accounts'::regclass
         ) THEN
           CREATE TRIGGER atlas_paper_accounting_origin_immutable
             BEFORE UPDATE OF accounting_origin_id ON atlas_paper_accounts
             FOR EACH ROW EXECUTE FUNCTION atlas_reject_paper_accounting_origin_mutation();
         END IF;
       END;
       $$`,
      `CREATE TABLE IF NOT EXISTS atlas_paper_accounting_evidence (
        id TEXT PRIMARY KEY,
        account_record_id TEXT NOT NULL,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT NOT NULL DEFAULT '',
        account_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        accounting_origin_id TEXT,
        event_kind TEXT NOT NULL,
        amount NUMERIC NOT NULL,
        cash_before NUMERIC NOT NULL,
        cash_after NUMERIC NOT NULL,
        account_revision_before BIGINT NOT NULL,
        account_revision_after BIGINT NOT NULL,
        linked_evidence_id TEXT,
        execution_id TEXT,
        operation_idempotency_key TEXT NOT NULL,
        operation_index SMALLINT NOT NULL DEFAULT 0,
        actor_user_id TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        authority_source TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        UNIQUE (account_record_id, account_revision_after),
        UNIQUE (account_record_id, operation_idempotency_key, operation_index),
        UNIQUE (id, account_record_id),
        UNIQUE (execution_id),
        FOREIGN KEY (account_record_id, organization_id, team_workspace_id, account_id, user_id)
          REFERENCES atlas_paper_accounts (id, organization_id, team_workspace_id, account_id, user_id),
        FOREIGN KEY (linked_evidence_id, account_record_id)
          REFERENCES atlas_paper_accounting_evidence (id, account_record_id),
        FOREIGN KEY (execution_id, account_record_id)
          REFERENCES atlas_paper_executions (id, account_record_id),
        CHECK (event_kind IN ('OPENING_FUNDING','EXTERNAL_DEPOSIT','EXTERNAL_WITHDRAWAL','EXTERNAL_REVERSAL','EXTERNAL_REPLACEMENT','EXECUTION')),
        CHECK (cash_before >= 0),
        CHECK (cash_after >= 0),
        CHECK (cash_after = cash_before + amount),
        CHECK (account_revision_after = account_revision_before + 1),
        CHECK ((event_kind='OPENING_FUNDING' AND amount > 0 AND cash_before=0 AND account_revision_before=-1 AND account_revision_after=0 AND accounting_origin_id IS NOT NULL)
          OR event_kind<>'OPENING_FUNDING'),
        CHECK ((event_kind='EXTERNAL_DEPOSIT' AND amount > 0) OR event_kind<>'EXTERNAL_DEPOSIT'),
        CHECK ((event_kind='EXTERNAL_WITHDRAWAL' AND amount < 0) OR event_kind<>'EXTERNAL_WITHDRAWAL'),
        CHECK ((event_kind='EXECUTION' AND execution_id IS NOT NULL) OR (event_kind<>'EXECUTION' AND execution_id IS NULL)),
        CHECK ((event_kind IN ('EXTERNAL_REVERSAL','EXTERNAL_REPLACEMENT') AND linked_evidence_id IS NOT NULL)
          OR (event_kind NOT IN ('EXTERNAL_REVERSAL','EXTERNAL_REPLACEMENT') AND linked_evidence_id IS NULL)),
        CHECK ((event_kind IN ('EXTERNAL_DEPOSIT','EXTERNAL_WITHDRAWAL','EXTERNAL_REVERSAL','EXTERNAL_REPLACEMENT')
          AND authority_source='authenticated_human_request' AND actor_role IN ('owner','admin') AND actor_user_id=user_id)
          OR event_kind NOT IN ('EXTERNAL_DEPOSIT','EXTERNAL_WITHDRAWAL','EXTERNAL_REVERSAL','EXTERNAL_REPLACEMENT')),
        CHECK ((event_kind='OPENING_FUNDING' AND authority_source='system_account_creation' AND actor_user_id='system' AND actor_role='system')
          OR event_kind<>'OPENING_FUNDING'),
        CHECK ((event_kind='EXECUTION' AND authority_source='canonical_execution') OR event_kind<>'EXECUTION')
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_atlas_paper_accounting_opening_once
        ON atlas_paper_accounting_evidence (account_record_id)
        WHERE event_kind='OPENING_FUNDING'`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_accounting_scope_revision
        ON atlas_paper_accounting_evidence
          (organization_id, team_workspace_id, account_id, user_id, account_revision_after ASC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_accounting_linked_evidence
        ON atlas_paper_accounting_evidence (account_record_id, linked_evidence_id)
        WHERE linked_evidence_id IS NOT NULL`,
      `CREATE OR REPLACE FUNCTION atlas_reject_paper_accounting_evidence_mutation()
       RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         RAISE EXCEPTION 'paper accounting evidence is append-only';
       END;
       $$`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_trigger
           WHERE tgname='atlas_paper_accounting_evidence_append_only'
             AND tgrelid='atlas_paper_accounting_evidence'::regclass
         ) THEN
           CREATE TRIGGER atlas_paper_accounting_evidence_append_only
             BEFORE UPDATE OR DELETE ON atlas_paper_accounting_evidence
             FOR EACH ROW EXECUTE FUNCTION atlas_reject_paper_accounting_evidence_mutation();
         END IF;
       END;
       $$`,
    ]),
  }),
  Object.freeze({
    id: '202609260003_durable_complete_equity_observations',
    description: 'Add immutable ordered PAPER equity observations bound to canonical account, accounting cutoff, positions, and authoritative marks.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_paper_equity_observations (
        id TEXT PRIMARY KEY,
        account_record_id TEXT NOT NULL,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT NOT NULL DEFAULT '',
        account_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        account_revision BIGINT NOT NULL,
        observation_order BIGINT NOT NULL,
        valuation_timestamp TIMESTAMPTZ NOT NULL,
        recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        accounting_origin_id TEXT,
        accounting_cutoff_evidence_id TEXT,
        accounting_cutoff_revision BIGINT,
        funding_cutoff_evidence_id TEXT,
        funding_cutoff_revision BIGINT,
        canonical_cash NUMERIC,
        denomination TEXT NOT NULL,
        position_manifest JSONB NOT NULL,
        signed_marked_value NUMERIC,
        equity NUMERIC,
        valuation_policy_version TEXT NOT NULL,
        completeness_status TEXT NOT NULL,
        reasons JSONB NOT NULL,
        operation_idempotency_key TEXT NOT NULL,
        UNIQUE (account_record_id, observation_order),
        UNIQUE (account_record_id, operation_idempotency_key),
        FOREIGN KEY (account_record_id, organization_id, team_workspace_id, account_id, user_id)
          REFERENCES atlas_paper_accounts (id, organization_id, team_workspace_id, account_id, user_id),
        FOREIGN KEY (accounting_cutoff_evidence_id, account_record_id)
          REFERENCES atlas_paper_accounting_evidence (id, account_record_id),
        FOREIGN KEY (funding_cutoff_evidence_id, account_record_id)
          REFERENCES atlas_paper_accounting_evidence (id, account_record_id),
        CHECK (account_revision >= 0),
        CHECK (observation_order > 0),
        CHECK (denomination='USD'),
        CHECK (completeness_status IN ('COMPLETE','INCOMPLETE','UNAVAILABLE')),
        CHECK ((completeness_status='COMPLETE' AND canonical_cash IS NOT NULL AND equity IS NOT NULL AND signed_marked_value IS NOT NULL AND jsonb_array_length(reasons)=0)
          OR (completeness_status<>'COMPLETE' AND equity IS NULL AND signed_marked_value IS NULL AND jsonb_array_length(reasons)>0))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_equity_observations_scope_order
        ON atlas_paper_equity_observations
          (organization_id, team_workspace_id, account_id, user_id, observation_order ASC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_equity_observations_account_revision
        ON atlas_paper_equity_observations (account_record_id, account_revision, observation_order ASC)`,
      `CREATE OR REPLACE FUNCTION atlas_reject_paper_equity_observation_mutation()
       RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         RAISE EXCEPTION 'paper equity observations are append-only';
       END;
       $$`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_trigger
           WHERE tgname='atlas_paper_equity_observations_append_only'
             AND tgrelid='atlas_paper_equity_observations'::regclass
         ) THEN
           CREATE TRIGGER atlas_paper_equity_observations_append_only
             BEFORE UPDATE OR DELETE ON atlas_paper_equity_observations
             FOR EACH ROW EXECUTE FUNCTION atlas_reject_paper_equity_observation_mutation();
         END IF;
       END;
       $$`,
    ]),
  }),
  Object.freeze({
    id: '202609260004_cash_flow_neutral_high_water',
    description: 'Add append-only cash-flow-neutral PAPER high-water checkpoints without calendar periods or risk authority.',
    statements: Object.freeze([
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_atlas_paper_equity_observations_record_account
        ON atlas_paper_equity_observations (id, account_record_id)`,
      `CREATE TABLE IF NOT EXISTS atlas_paper_high_water_checkpoints (
        id TEXT PRIMARY KEY,
        account_record_id TEXT NOT NULL,
        organization_id TEXT NOT NULL,
        team_workspace_id TEXT NOT NULL DEFAULT '',
        account_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        accounting_origin_id TEXT NOT NULL,
        accounting_contract_version TEXT NOT NULL,
        checkpoint_order BIGINT NOT NULL,
        checkpoint_revision BIGINT NOT NULL,
        source_observation_id TEXT NOT NULL,
        source_observation_order BIGINT NOT NULL,
        source_observation_revision BIGINT NOT NULL,
        funding_cutoff_evidence_id TEXT NOT NULL,
        funding_cutoff_revision BIGINT NOT NULL,
        cumulative_funding NUMERIC NOT NULL,
        normalized_value NUMERIC NOT NULL,
        high_water_value NUMERIC NOT NULL,
        high_water_observation_id TEXT NOT NULL,
        high_water_observation_order BIGINT NOT NULL,
        predecessor_checkpoint_id TEXT,
        completeness_status TEXT NOT NULL,
        availability_status TEXT NOT NULL,
        recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        UNIQUE (id, account_record_id),
        UNIQUE (account_record_id, checkpoint_order),
        UNIQUE (account_record_id, checkpoint_revision),
        UNIQUE (account_record_id, source_observation_id),
        FOREIGN KEY (account_record_id, organization_id, team_workspace_id, account_id, user_id)
          REFERENCES atlas_paper_accounts (id, organization_id, team_workspace_id, account_id, user_id),
        FOREIGN KEY (source_observation_id, account_record_id)
          REFERENCES atlas_paper_equity_observations (id, account_record_id),
        FOREIGN KEY (high_water_observation_id, account_record_id)
          REFERENCES atlas_paper_equity_observations (id, account_record_id),
        FOREIGN KEY (funding_cutoff_evidence_id, account_record_id)
          REFERENCES atlas_paper_accounting_evidence (id, account_record_id),
        FOREIGN KEY (predecessor_checkpoint_id, account_record_id)
          REFERENCES atlas_paper_high_water_checkpoints (id, account_record_id),
        CHECK (accounting_contract_version='cash-flow-neutral-high-water-v1'),
        CHECK (checkpoint_order > 0),
        CHECK (checkpoint_revision = checkpoint_order - 1),
        CHECK (source_observation_order > 0),
        CHECK (source_observation_revision >= 0),
        CHECK (funding_cutoff_revision >= 0),
        CHECK (high_water_observation_order > 0),
        CHECK (high_water_value >= normalized_value),
        CHECK (completeness_status='COMPLETE'),
        CHECK (availability_status='AVAILABLE'),
        CHECK ((checkpoint_order=1 AND predecessor_checkpoint_id IS NULL)
          OR (checkpoint_order>1 AND predecessor_checkpoint_id IS NOT NULL))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_high_water_scope_order
        ON atlas_paper_high_water_checkpoints
          (organization_id, team_workspace_id, account_id, user_id, checkpoint_order ASC)`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_paper_high_water_source_order
        ON atlas_paper_high_water_checkpoints (account_record_id, source_observation_order ASC)`,
      `CREATE OR REPLACE FUNCTION atlas_reject_paper_high_water_checkpoint_mutation()
       RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         RAISE EXCEPTION 'paper high-water checkpoints are append-only';
       END;
       $$`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_trigger
           WHERE tgname='atlas_paper_high_water_checkpoints_append_only'
             AND tgrelid='atlas_paper_high_water_checkpoints'::regclass
         ) THEN
           CREATE TRIGGER atlas_paper_high_water_checkpoints_append_only
             BEFORE UPDATE OR DELETE ON atlas_paper_high_water_checkpoints
             FOR EACH ROW EXECUTE FUNCTION atlas_reject_paper_high_water_checkpoint_mutation();
         END IF;
       END;
       $$`,
    ]),
  }),
  Object.freeze({
    id: '202610130001_governed_review_start_idempotency',
    description: 'Keep governed review start identity unique across active and terminal states within its tenant scope.',
    statements: Object.freeze([
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_atlas_governed_review_preparations_request_unique
        ON atlas_governed_review_preparations
          (organization_id, user_id, COALESCE(team_workspace_id, ''), (payload->>'idempotencyKey'))
        WHERE payload->>'idempotencyKey' IS NOT NULL`,
    ]),
  }),
  Object.freeze({
    id: '202612200001_owner_discovery_lifecycle',
    description: 'Scoped durable research discovery runs and private public-evidence cache and worker lease.',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS atlas_investment_discovery_runs (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued','running','paused','completed','failed','cancelled','disabled')),
        payload JSONB NOT NULL,
        approval_ref TEXT NOT NULL,
        authorization_expires_at TIMESTAMPTZ NOT NULL,
        due_at TIMESTAMPTZ NOT NULL,
        lease_until TIMESTAMPTZ,
        claim_token TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (organization_id, user_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_atlas_investment_discovery_due
        ON atlas_investment_discovery_runs (status, due_at, lease_until)`,
      `CREATE TABLE IF NOT EXISTS atlas_investment_discovery_provider_state (
        id TEXT PRIMARY KEY,
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        expires_at TIMESTAMPTZ NOT NULL,
        claim_token TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
    ]),
  }),
  RESTRICTED_DISCOVERY_ACCESS_MIGRATION,
  RECURRING_DISCOVERY_ACCESS_MIGRATION,
  DISCOVERY_NOTIFICATION_MIGRATION,
])

export function buildMigrationSql(migrations = MIGRATIONS) {
  return migrations.flatMap((migration) => migration.statements).join(';\n')
}

export async function runMigrations(database, { migrations = MIGRATIONS } = {}) {
  if (!database?.connected) {
    return {
      ok: true,
      disabled: true,
      applied: [],
      skipped: migrations.map((migration) => migration.id),
    }
  }

  const applied = []
  await database.query(`CREATE TABLE IF NOT EXISTS atlas_schema_migrations (
    id TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    applied_at TIMESTAMPTZ DEFAULT NOW()
  )`)

  for (const migration of migrations) {
    await database.transaction(async (client) => {
      const existing = await client.query('SELECT id FROM atlas_schema_migrations WHERE id = $1', [migration.id])
      if (existing.rows.length > 0) return

      for (const statement of migration.statements) {
        await client.query(statement)
      }

      await client.query(
        'INSERT INTO atlas_schema_migrations (id, description) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
        [migration.id, migration.description],
      )
      applied.push(migration.id)
    })
  }

  return {
    ok: true,
    disabled: false,
    applied,
    skipped: migrations.filter((migration) => !applied.includes(migration.id)).map((migration) => migration.id),
  }
}
