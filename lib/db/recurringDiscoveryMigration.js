import { RESTRICTED_DISCOVERY_ACCESS_MIGRATION } from './restrictedDiscoveryMigration.js'

// An independent role and routine preserve the previously qualified one-shot pilot.
// Only the administrator may provision/withdraw the short-lived grant and its
// capacity attestation. No application/financial table privileges are granted.
export const RECURRING_DISCOVERY_ACCESS_MIGRATION = Object.freeze({
  id: '202612210002_restricted_recurring_discovery_access',
  description: 'Scoped weekly discovery authorization, reservation ledger and restricted lifecycle RPC.',
  statements: Object.freeze([
    `CREATE ROLE atlas_discovery_recurring NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`,
    `CREATE TABLE atlas_discovery_private.recurring_authorization (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      job_id text NOT NULL, run_id text NOT NULL, organization_id text NOT NULL, user_id text NOT NULL,
      approval_ref text NOT NULL, snapshot_date date NOT NULL, manifest jsonb NOT NULL,
      issued_at timestamptz NOT NULL DEFAULT statement_timestamp(), expires_at timestamptz NOT NULL,
      withdrawn_at timestamptz, capacity_month date NOT NULL, capacity_verified_at timestamptz NOT NULL,
      available_runner_minutes integer NOT NULL CHECK (available_runner_minutes BETWEEN 120 AND 1500),
      available_neon_cu_hours numeric NOT NULL CHECK (available_neon_cu_hours BETWEEN 4.2 AND 75),
      available_neon_transfer_mb integer NOT NULL CHECK (available_neon_transfer_mb BETWEEN 350 AND 3750),
      available_neon_storage_mb integer NOT NULL CHECK (available_neon_storage_mb BETWEEN 100 AND 750),
      CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '14 days'),
      CHECK (jsonb_typeof(manifest)='array' AND jsonb_array_length(manifest)=110)
    )`,
    `CREATE TABLE atlas_discovery_private.recurring_execution (
      week_start date PRIMARY KEY, month_start date NOT NULL, approval_ref text NOT NULL,
      started_at timestamptz NOT NULL, deadline timestamptz NOT NULL, session_token text NOT NULL UNIQUE,
      runner_minutes integer NOT NULL DEFAULT 120 CHECK (runner_minutes=120),
      neon_cu_hours numeric NOT NULL DEFAULT 4.2 CHECK (neon_cu_hours=4.2),
      transfer_mb integer NOT NULL DEFAULT 350 CHECK (transfer_mb=350),
      claims integer NOT NULL DEFAULT 0 CHECK (claims BETWEEN 0 AND 112),
      gate_token text, claim_token text, reserved_current integer NOT NULL DEFAULT 0 CHECK (reserved_current IN (0,2)),
      checkpointed boolean NOT NULL DEFAULT false, cache_read boolean NOT NULL DEFAULT false
    )`,
    `REVOKE ALL ON TABLE atlas_discovery_private.recurring_authorization, atlas_discovery_private.recurring_execution FROM PUBLIC, atlas_discovery_pilot, atlas_discovery_recurring`,
    `CREATE FUNCTION atlas_discovery_private.recurring_valid_page(page jsonb, target jsonb, snapshot date, reservation integer)
      RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $function$
      SELECT COALESCE(jsonb_typeof(page)='object' AND octet_length(page::text)<=262144
        AND page->>'universe'=target->>'universe' AND page->>'offset'=target->>'offset' AND page->>'status'='COMPLETE'
        AND jsonb_typeof(page->'candidates')='array' AND jsonb_array_length(page->'candidates')=1
        AND page #>> '{candidates,0,symbol}'=target->>'symbol'
        AND (target->>'universe'<>'top100' OR (page #>> '{snapshot,asOf}'=snapshot::text
          AND page #>> '{snapshot,status}'='DATED' AND (page #>> '{candidates,0,sourceRank}')::integer=(target->>'offset')::integer+1))
        AND page #>> '{candidates,0,stage}' IN ('SCREENED','RESEARCH_QUALIFIED')
        AND page #>> '{candidates,0,sourceUrl}' LIKE 'https://%'
        AND NOT ((page #> '{candidates,0}') ?| ARRAY['recommendation','sizing','proposedPlan'])
        AND page #>> '{boundaries,researchOnly}'='true' AND page #>> '{boundaries,recommendationAuthority}'='false'
        AND page #>> '{boundaries,governedTradingAuthority}'='false' AND page #>> '{boundaries,liveBrokerExecution}'='NEVER'
        AND page #>> '{providerBudget,quoteRequests}'='0'
        AND (page #>> '{providerBudget,maxSecRequests}')::integer BETWEEN 0 AND reservation, false)
      $function$`,
    `REVOKE ALL ON FUNCTION atlas_discovery_private.recurring_valid_page(jsonb,jsonb,date,integer) FROM PUBLIC, atlas_discovery_pilot, atlas_discovery_recurring`,
    // Fixed SQL, server clock, server-derived next issuer and scope. A runner
    // can only submit one validated research page for the currently held claim.
    `CREATE FUNCTION atlas_discovery_private.recurring_call(reference text, operation text, args jsonb)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $function$
      DECLARE
        grant_row atlas_discovery_private.recurring_authorization%ROWTYPE;
        execution atlas_discovery_private.recurring_execution%ROWTYPE;
        job public.atlas_investment_discovery_runs%ROWTYPE;
        now_at timestamptz := statement_timestamp();
        local_now timestamp := now_at AT TIME ZONE 'America/New_York';
        week_at date := date_trunc('week',local_now)::date;
        month_at date := date_trunc('month',local_now)::date;
        gate_id constant text := 'discovery-worker-gate-v1';
        budget_id constant text := 'long-term-monitor-provider-budget-v1';
        token text; member_role text; target jsonb; cache_key text; item jsonb; cycle jsonb;
        prior jsonb; candidates jsonb; new_changes jsonb; new_qualification jsonb;
        demand integer; total_minutes integer; total_cu numeric; total_transfer integer;
        result_status text; notice_text text; due timestamptz; retry_seconds bigint;
      BEGIN
        IF session_user <> 'atlas_discovery_recurring' OR args IS NULL OR octet_length(args::text)>524288 THEN RETURN NULL; END IF;
        SELECT * INTO grant_row FROM atlas_discovery_private.recurring_authorization WHERE singleton AND approval_ref=reference FOR UPDATE;
        IF NOT FOUND THEN RETURN NULL; END IF;
        SELECT * INTO execution FROM atlas_discovery_private.recurring_execution WHERE session_token=args->>'sessionToken'
          AND approval_ref=reference FOR UPDATE;
        IF operation='release' THEN
          IF NOT FOUND OR execution.gate_token IS NULL OR execution.gate_token IS DISTINCT FROM args->>'token' THEN RETURN NULL; END IF;
          UPDATE public.atlas_investment_discovery_provider_state SET claim_token=NULL,updated_at=now_at,
            expires_at=GREATEST(now_at+interval '2 seconds',COALESCE((SELECT (payload->>'secCooldownUntil')::timestamptz
              FROM public.atlas_operator_actions WHERE id=budget_id AND payload->>'kind'=budget_id),now_at))
            WHERE id=gate_id AND claim_token=execution.gate_token;
          UPDATE atlas_discovery_private.recurring_execution SET gate_token=NULL,claim_token=NULL,reserved_current=0,checkpointed=false WHERE week_start=execution.week_start;
          RETURN 'true'::jsonb;
        END IF;
        IF grant_row.withdrawn_at IS NOT NULL OR grant_row.expires_at<=now_at OR grant_row.capacity_month<>month_at
          OR grant_row.capacity_verified_at>now_at OR grant_row.capacity_verified_at<grant_row.issued_at-interval '1 day'
          OR (now_at AT TIME ZONE 'UTC')::date-grant_row.snapshot_date NOT BETWEEN 0 AND 30 THEN RETURN NULL; END IF;
        SELECT * INTO job FROM public.atlas_investment_discovery_runs WHERE id=grant_row.job_id AND run_id=grant_row.run_id
          AND organization_id=grant_row.organization_id AND user_id=grant_row.user_id AND approval_ref=reference
          AND authorization_expires_at=grant_row.expires_at FOR UPDATE;
        IF NOT FOUND OR (job.payload->>'ownerConfirmed'='true' AND job.payload->>'maxSecRequests'='220'
          AND job.payload #>> '{schedule,enabled}'='true' AND job.payload #>> '{schedule,frequencyHours}'='156') IS NOT TRUE THEN RETURN NULL; END IF;
        SELECT m.role INTO member_role FROM public.atlas_organization_memberships m
          JOIN public.atlas_organizations o ON o.id=m.organization_id AND o.status='active'
          JOIN public.atlas_users u ON u.id=m.user_id AND u.provider='netlify-identity'
          WHERE m.organization_id=grant_row.organization_id AND m.user_id=grant_row.user_id
            AND m.role IN ('owner','admin') AND m.status='active' AND m.revoked_at IS NULL
            AND u.id='netlify-identity:' || u.provider_subject AND u.role IN ('owner','admin','analyst','viewer');
        IF NOT FOUND THEN RETURN NULL; END IF;
        IF operation='admit' THEN
          IF extract(isodow FROM local_now)<>1 OR local_now::time<time '06:00' OR grant_row.manifest IS DISTINCT FROM args->'manifest'
            OR grant_row.snapshot_date::text IS DISTINCT FROM args->>'snapshot' OR grant_row.expires_at IS DISTINCT FROM (args->>'expiresAt')::timestamptz THEN RETURN NULL; END IF;
          IF EXISTS(SELECT 1 FROM atlas_discovery_private.recurring_execution WHERE deadline>now_at) THEN RETURN NULL; END IF;
          SELECT COALESCE(sum(runner_minutes),0),COALESCE(sum(neon_cu_hours),0),COALESCE(sum(transfer_mb),0) INTO total_minutes,total_cu,total_transfer
            FROM atlas_discovery_private.recurring_execution WHERE month_start=month_at;
          IF total_minutes+120>LEAST(600,grant_row.available_runner_minutes) OR total_cu+4.2>grant_row.available_neon_cu_hours
            OR total_transfer+350>grant_row.available_neon_transfer_mb THEN RETURN NULL; END IF;
          token := gen_random_uuid()::text;
          INSERT INTO atlas_discovery_private.recurring_execution(week_start,month_start,approval_ref,started_at,deadline,session_token)
            VALUES(week_at,month_at,reference,now_at,LEAST(now_at+interval '115 minutes',grant_row.expires_at),token)
            ON CONFLICT(week_start) DO NOTHING;
          IF NOT FOUND THEN RETURN NULL; END IF;
          RETURN jsonb_build_object('sessionToken',token,'deadline',LEAST(now_at+interval '115 minutes',grant_row.expires_at));
        END IF;
        IF execution.session_token IS NULL OR execution.deadline<=now_at THEN RETURN NULL; END IF;
        IF operation='inspect' THEN RETURN jsonb_build_object('status',job.status,'dueAt',GREATEST(job.due_at,
          COALESCE((SELECT expires_at FROM public.atlas_investment_discovery_provider_state WHERE id=gate_id),job.due_at)),
          'notice',job.payload #>> '{cycle,notice}'); END IF;
        IF job.status NOT IN ('queued','running','completed') THEN RETURN NULL; END IF;
        IF operation='acquire' THEN
          IF job.due_at>now_at OR (job.status='running' AND job.lease_until>now_at) OR execution.deadline<=now_at+interval '90 seconds' THEN RETURN NULL; END IF;
          token:=gen_random_uuid()::text;
          INSERT INTO public.atlas_investment_discovery_provider_state AS gate(id,payload,expires_at,claim_token,updated_at)
            VALUES(gate_id,'{}',now_at+interval '90 seconds',token,now_at)
            ON CONFLICT(id) DO UPDATE SET expires_at=EXCLUDED.expires_at,claim_token=EXCLUDED.claim_token,updated_at=EXCLUDED.updated_at
            WHERE gate.expires_at<=now_at;
          IF NOT FOUND THEN RETURN NULL; END IF;
          UPDATE atlas_discovery_private.recurring_execution SET gate_token=token,claim_token=NULL,reserved_current=0,checkpointed=false,cache_read=false WHERE week_start=execution.week_start;
          RETURN to_jsonb(token);
        END IF;
        IF execution.gate_token IS NULL OR NOT EXISTS(SELECT 1 FROM public.atlas_investment_discovery_provider_state
          WHERE id=gate_id AND claim_token=execution.gate_token AND expires_at>now_at) THEN RETURN NULL; END IF;
        IF operation='gate_current' THEN RETURN to_jsonb(execution.gate_token IS NOT DISTINCT FROM args->>'token'); END IF;
        IF operation='claim' THEN
          IF execution.claim_token IS NOT NULL OR execution.claims>=112 OR job.due_at>now_at OR (job.status='running' AND job.lease_until>now_at) THEN RETURN NULL; END IF;
          -- Bound repeated full-cycle payload transfers. At most 112 claims of
          -- 2 MiB plus 112 cached pages of 256 KiB fit the 350 MB reservation.
          IF octet_length(job.payload::text)>2097152 THEN RETURN NULL; END IF;
          IF job.status='completed' THEN
            -- A new cycle reuses prior results via the existing validated cache
            -- rather than carrying expired checked flags across weeks.
            job.run_id:=gen_random_uuid()::text;
            job.payload:=jsonb_set(job.payload,'{cycle}',jsonb_build_object('version','owner-discovery-cycle-v1','status','IDLE',
              'results',job.payload #> '{cycle,results}','checked','[]'::jsonb,'changes','[]'::jsonb,'qualificationChanges','[]'::jsonb,
              'pages',0,'reservedSec',0,'reportedSecCeiling',0,'inFlight',false,'workerActive',false,'retryAt',NULL,'notice',NULL,
              'startedAt',floor(extract(epoch FROM now_at)*1000)::bigint,'updatedAt',NULL));
            UPDATE atlas_discovery_private.recurring_authorization SET run_id=job.run_id WHERE singleton;
          END IF;
          token:=gen_random_uuid()::text;
          UPDATE public.atlas_investment_discovery_runs SET status='running',run_id=job.run_id,payload=job.payload,
            claim_token=token,lease_until=now_at+interval '90 seconds',updated_at=now_at WHERE id=job.id RETURNING * INTO job;
          UPDATE atlas_discovery_private.recurring_execution SET claim_token=token,claims=claims+1 WHERE week_start=execution.week_start;
          RETURN to_jsonb(job)||jsonb_build_object('token',token,'previous_status','queued',
            'scope',jsonb_build_object('organizationId',job.organization_id,'userId',job.user_id,'teamWorkspaceId',NULL));
        END IF;
        IF job.status<>'running' OR job.lease_until<=now_at OR job.claim_token IS NULL OR job.claim_token IS DISTINCT FROM execution.claim_token
          OR args->>'claimToken' IS DISTINCT FROM execution.claim_token THEN RETURN NULL; END IF;
        IF operation='is_current' THEN RETURN 'true'::jsonb; END IF;
        IF operation='authority' THEN RETURN jsonb_build_object('role',member_role,'user',jsonb_build_object('id',job.user_id),
          'tenantContext',jsonb_build_object('organizationId',job.organization_id,'userId',job.user_id,'teamWorkspaceId',NULL)); END IF;
        cycle:=job.payload->'cycle';
        SELECT value INTO target FROM jsonb_array_elements(grant_row.manifest) WITH ORDINALITY t(value,ordinality)
          WHERE NOT (cycle->'checked' ? (value->>'symbol')) ORDER BY ordinality LIMIT 1;
        IF target IS NOT NULL THEN
          cache_key:='discovery-page-v1:'||(target->>'universe')||':'||(target->>'symbol')||':'||grant_row.snapshot_date::text;
          demand:=(target->>'maxSecRequests')::integer;
        END IF;
        IF operation='read_cache' THEN
          IF target IS NULL OR execution.cache_read OR args->>'cacheId' IS DISTINCT FROM cache_key THEN RETURN NULL; END IF;
          UPDATE atlas_discovery_private.recurring_execution SET cache_read=true WHERE week_start=execution.week_start;
          SELECT payload INTO item FROM public.atlas_investment_discovery_provider_state WHERE id=cache_key AND claim_token IS NULL AND expires_at>now_at;
          RETURN item;
        END IF;
        IF operation='reserve' THEN
          IF target IS NULL OR demand<>2 OR execution.reserved_current<>0 OR execution.checkpointed
            OR (cycle->>'reservedSec')::integer+2>220 OR (cycle->>'pages')::integer>=112 THEN RETURN NULL; END IF;
          WITH budget_clock AS (SELECT floor(extract(epoch FROM now_at)/60)::bigint AS minute_bucket,
            floor(extract(epoch FROM now_at)/86400)::bigint AS day_bucket)
          INSERT INTO public.atlas_operator_actions AS budget(id,status,severity,payload,created_at,updated_at)
          SELECT budget_id,'active','information',jsonb_build_object('kind',budget_id,'minute',minute_bucket,'day',day_bucket,
            'limits',jsonb_build_array(0,2,0,220),'minuteQuotes',0,'minuteSec',2,'dayQuotes',0,'daySec',2),now_at,now_at FROM budget_clock WHERE TRUE
          ON CONFLICT(id) DO UPDATE SET updated_at=EXCLUDED.updated_at,payload=EXCLUDED.payload||jsonb_build_object(
            'secCooldownUntil',budget.payload->'secCooldownUntil',
            'minuteQuotes',CASE WHEN budget.payload->'minute'=EXCLUDED.payload->'minute' THEN (budget.payload->>'minuteQuotes')::bigint ELSE 0 END,
            'dayQuotes',CASE WHEN budget.payload->'day'=EXCLUDED.payload->'day' THEN (budget.payload->>'dayQuotes')::bigint ELSE 0 END,
            'minuteSec',2+CASE WHEN budget.payload->'minute'=EXCLUDED.payload->'minute' THEN (budget.payload->>'minuteSec')::bigint ELSE 0 END,
            'daySec',2+CASE WHEN budget.payload->'day'=EXCLUDED.payload->'day' THEN (budget.payload->>'daySec')::bigint ELSE 0 END)
          WHERE budget.payload->>'kind'=budget_id AND budget.status='active' AND budget.updated_at<=EXCLUDED.updated_at
            AND budget.organization_id IS NULL AND budget.team_workspace_id IS NULL AND budget.user_id IS NULL
            AND (budget.payload->'limits' IS NULL OR budget.payload->'day'<EXCLUDED.payload->'day' OR budget.payload->'limits'=EXCLUDED.payload->'limits')
            AND COALESCE((budget.payload->>'secCooldownUntil')::timestamptz,'epoch'::timestamptz)<=now_at
            AND (budget.payload->'minute'<EXCLUDED.payload->'minute' OR (budget.payload->>'minuteSec')::bigint+2<=2)
            AND (budget.payload->'day'<EXCLUDED.payload->'day' OR (budget.payload->>'daySec')::bigint+2<=220);
          IF NOT FOUND THEN RETURN NULL; END IF;
          -- Count capacity even if the host dies before the provider request.
          UPDATE public.atlas_investment_discovery_runs SET payload=jsonb_set(payload,'{cycle,reservedSec}',to_jsonb((cycle->>'reservedSec')::integer+2)) WHERE id=job.id;
          UPDATE atlas_discovery_private.recurring_execution SET reserved_current=2 WHERE week_start=execution.week_start;
          RETURN 'true'::jsonb;
        END IF;
        IF operation='checkpoint' THEN
          IF target IS NULL OR execution.checkpointed OR (cycle->>'pages')::integer>=112 THEN RETURN NULL; END IF;
          IF demand=2 AND execution.reserved_current=0 AND NOT EXISTS(SELECT 1 FROM public.atlas_investment_discovery_provider_state
            WHERE id=cache_key AND claim_token IS NULL AND expires_at>now_at) THEN RETURN NULL; END IF;
          UPDATE public.atlas_investment_discovery_runs SET payload=jsonb_set(jsonb_set(payload,'{cycle,pages}',to_jsonb((cycle->>'pages')::integer+1)),
            '{cycle,inFlight}','true'),updated_at=now_at WHERE id=job.id;
          UPDATE atlas_discovery_private.recurring_execution SET checkpointed=true WHERE week_start=execution.week_start;
          RETURN 'true'::jsonb;
        END IF;
        IF operation='cooldown' THEN
          retry_seconds:=(args->>'seconds')::bigint;
          IF execution.reserved_current<>2 OR retry_seconds IS NULL OR retry_seconds NOT BETWEEN 1 AND 31536000 THEN RETURN NULL; END IF;
          UPDATE public.atlas_operator_actions SET updated_at=now_at,payload=payload||jsonb_build_object('secCooldownUntil',GREATEST(
            COALESCE((payload->>'secCooldownUntil')::timestamptz,'epoch'::timestamptz),now_at+retry_seconds*interval '1 second'))
            WHERE id=budget_id AND payload->>'kind'=budget_id AND status='active' AND organization_id IS NULL AND team_workspace_id IS NULL AND user_id IS NULL;
          RETURN to_jsonb(FOUND);
        END IF;
        IF operation='save_cache' THEN
          item:=args->'page';
          IF target IS NULL OR NOT execution.checkpointed OR args->>'cacheId' IS DISTINCT FROM cache_key
            OR NOT atlas_discovery_private.recurring_valid_page(item,target,grant_row.snapshot_date,execution.reserved_current)
            OR (demand=2 AND execution.reserved_current<>2)
            OR ((args->>'expiresAt')::timestamptz>now_at AND (args->>'expiresAt')::timestamptz<=now_at+interval '6 hours'
              AND (args->>'expiresAt')::timestamptz=(item #>> '{candidates,0,evidenceReusableUntil}')::timestamptz) IS NOT TRUE THEN RETURN NULL; END IF;
          INSERT INTO public.atlas_investment_discovery_provider_state(id,payload,expires_at,updated_at)
            VALUES(cache_key,item,(args->>'expiresAt')::timestamptz,now_at)
            ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload,expires_at=EXCLUDED.expires_at,updated_at=EXCLUDED.updated_at
            WHERE atlas_investment_discovery_provider_state.expires_at<=now_at;
          RETURN 'true'::jsonb;
        END IF;
        IF operation='finish' THEN
          result_status:=args->>'status'; notice_text:=left(args->>'notice',240); item:=args->'page';
          IF result_status IS NULL OR result_status NOT IN ('queued','completed','paused','failed','disabled') THEN RETURN NULL; END IF;
          IF item IS NOT NULL AND item<>'null'::jsonb THEN
            IF target IS NULL OR NOT execution.checkpointed OR result_status NOT IN ('queued','completed')
              OR NOT atlas_discovery_private.recurring_valid_page(item,target,grant_row.snapshot_date,execution.reserved_current) THEN RETURN NULL; END IF;
            IF demand=2 AND execution.reserved_current=0 AND NOT EXISTS(SELECT 1 FROM public.atlas_investment_discovery_provider_state
              WHERE id=cache_key AND claim_token IS NULL AND expires_at>now_at AND payload->'candidates'=item->'candidates') THEN RETURN NULL; END IF;
            new_changes:=COALESCE(args->'changes','[]'::jsonb); new_qualification:=COALESCE(args->'qualificationChanges','[]'::jsonb);
            IF jsonb_typeof(new_changes)<>'array' OR jsonb_array_length(new_changes)>4 OR jsonb_typeof(new_qualification)<>'array'
              OR jsonb_array_length(new_qualification)>2 OR EXISTS(SELECT 1 FROM jsonb_array_elements(new_changes||new_qualification) c WHERE c->>'symbol' IS DISTINCT FROM target->>'symbol') THEN RETURN NULL; END IF;
            prior:=cycle #> ARRAY['results',target->>'universe','candidates'];
            SELECT COALESCE(jsonb_agg(value ORDER BY ordinality),'[]'::jsonb) INTO candidates
              FROM jsonb_array_elements(COALESCE(prior,'[]'::jsonb)) WITH ORDINALITY t(value,ordinality)
              WHERE value->>'symbol' IS DISTINCT FROM target->>'symbol';
            cycle:=jsonb_set(cycle,ARRAY['results',target->>'universe'],jsonb_set(item,'{candidates}',candidates||(item->'candidates')));
            cycle:=cycle||jsonb_build_object('checked',cycle->'checked'||jsonb_build_array(target->>'symbol'),
              'changes',cycle->'changes'||new_changes,'qualificationChanges',COALESCE(cycle->'qualificationChanges','[]'::jsonb)||new_qualification,
              'reportedSecCeiling',(cycle->>'reportedSecCeiling')::integer+(item #>> '{providerBudget,maxSecRequests}')::integer);
            IF octet_length(jsonb_set(job.payload,'{cycle}',cycle)::text)>2097152 THEN
              cycle:=job.payload->'cycle'; result_status:='paused'; notice_text:='Recurring discovery reached the research payload limit. Existing progress is retained.';
            END IF;
          END IF;
          IF (result_status='completed') IS DISTINCT FROM (jsonb_array_length(cycle->'checked')=110) AND result_status IN ('queued','completed') THEN RETURN NULL; END IF;
          due:=CASE WHEN result_status='completed' THEN now_at+interval '156 hours' ELSE now_at+interval '2 seconds' END;
          IF result_status='queued' THEN due:=GREATEST(due,COALESCE((SELECT (payload->>'secCooldownUntil')::timestamptz
            FROM public.atlas_operator_actions WHERE id=budget_id AND payload->>'kind'=budget_id),due)); END IF;
          UPDATE public.atlas_investment_discovery_runs SET status=result_status,payload=jsonb_set(payload,'{cycle}',cycle||jsonb_build_object(
            'notice',notice_text,'updatedAt',floor(extract(epoch FROM now_at)*1000)::bigint,'inFlight',false)),
            due_at=due,updated_at=now_at,claim_token=NULL,lease_until=NULL WHERE id=job.id;
          RETURN 'true'::jsonb;
        END IF;
        RETURN NULL;
      END $function$`,
    `REVOKE ALL ON FUNCTION atlas_discovery_private.recurring_call(text,text,jsonb) FROM PUBLIC, atlas_discovery_pilot`,
    `GRANT USAGE ON SCHEMA atlas_discovery_private TO atlas_discovery_recurring`,
    `GRANT EXECUTE ON FUNCTION atlas_discovery_private.recurring_call(text,text,jsonb) TO atlas_discovery_recurring`,
    RESTRICTED_DISCOVERY_ACCESS_MIGRATION.statements.at(-1).replaceAll('atlas_discovery_pilot', 'atlas_discovery_recurring'),
  ]),
})
