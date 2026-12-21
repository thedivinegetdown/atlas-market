// One-shot pilot only. The routine is the only application-data privilege
// granted to the dedicated NOLOGIN role. Existing tables and ACLs are unchanged.
export const RESTRICTED_DISCOVERY_ACCESS_MIGRATION = Object.freeze({
  id: '202612210001_restricted_discovery_pilot_access',
  description: 'Private one-shot discovery authorization and scoped database execution boundary.',
  statements: Object.freeze([
    `CREATE ROLE atlas_discovery_pilot NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`,
    `CREATE SCHEMA atlas_discovery_private`,
    `REVOKE ALL ON SCHEMA atlas_discovery_private FROM PUBLIC`,
    `CREATE TABLE atlas_discovery_private.pilot_authorization (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      run_id text NOT NULL UNIQUE, organization_id text NOT NULL, user_id text NOT NULL,
      approval_ref text NOT NULL, cache_id text NOT NULL CHECK (cache_id ~ '^discovery-page-v1:top100:[A-Z0-9.-]+:[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
      issued_at timestamptz NOT NULL DEFAULT statement_timestamp(), expires_at timestamptz NOT NULL,
      withdrawn_at timestamptz, started_at timestamptz, gate_token text, claim_token text,
      reserved_sec integer NOT NULL DEFAULT 0 CHECK (reserved_sec IN (0,2)),
      CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '30 minutes')
    )`,
    `CREATE FUNCTION atlas_discovery_private.valid_page(page jsonb, expected_symbol text, maximum_reservation integer)
      RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $function$
      SELECT COALESCE(jsonb_typeof(page)='object' AND octet_length(page::text) <= 262144
        AND page->>'universe'='top100' AND page->>'offset'='0'
        AND page->>'status'='COMPLETE' AND jsonb_typeof(page->'candidates')='array'
        AND jsonb_array_length(page->'candidates')=1
        AND page #>> '{candidates,0,symbol}'=expected_symbol
        AND page #>> '{candidates,0,sourceRank}'='1'
        AND page #>> '{candidates,0,stage}' IN ('SCREENED','RESEARCH_QUALIFIED')
        AND page #>> '{candidates,0,sourceUrl}' LIKE 'https://www.sec.gov/%'
        AND NOT ((page #> '{candidates,0}') ?| ARRAY['recommendation','sizing','proposedPlan'])
        AND page #>> '{boundaries,researchOnly}'='true'
        AND page #>> '{boundaries,recommendationAuthority}'='false'
        AND page #>> '{boundaries,governedTradingAuthority}'='false'
        AND page #>> '{boundaries,liveBrokerExecution}'='NEVER'
        AND page #>> '{providerBudget,quoteRequests}'='0'
        AND (page #>> '{providerBudget,maxSecRequests}')::integer BETWEEN 0 AND maximum_reservation, false)
      $function$`,
    `REVOKE ALL ON FUNCTION atlas_discovery_private.valid_page(jsonb,text,integer) FROM PUBLIC`,
    // No dynamic SQL or caller-supplied identity, budget limits or clock.
    // The grant row is locked for each operation; the existing worker gate and
    // global SEC budget row remain the shared concurrency controls.
    `CREATE FUNCTION atlas_discovery_private.pilot_call(request_run_id text, operation text, args jsonb)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $function$
      DECLARE
        grant_row atlas_discovery_private.pilot_authorization%ROWTYPE;
        job public.atlas_investment_discovery_runs%ROWTYPE;
        now_at timestamptz := statement_timestamp();
        gate_id constant text := 'discovery-worker-gate-v1';
        budget_id constant text := 'long-term-monitor-provider-budget-v1';
        token text;
        member_role text;
        item jsonb;
        checked_result jsonb;
        retry_seconds bigint;
        affected integer;
        result_status text;
      BEGIN
        IF session_user <> 'atlas_discovery_pilot' OR args IS NULL OR octet_length(args::text) > 300000 THEN RETURN NULL; END IF;
        SELECT * INTO grant_row FROM atlas_discovery_private.pilot_authorization WHERE singleton AND run_id=request_run_id FOR UPDATE;
        IF NOT FOUND THEN RETURN NULL; END IF;
        -- Cleanup can only clear the exact leased token owned by this grant.
        -- A persisted provider cooldown cannot be shortened by cleanup.
        IF operation='release' THEN
          UPDATE public.atlas_investment_discovery_provider_state SET claim_token=NULL, updated_at=now_at,
            expires_at=GREATEST(now_at + interval '2 seconds',
              COALESCE((SELECT (payload->>'secCooldownUntil')::timestamptz FROM public.atlas_operator_actions WHERE id=budget_id AND payload->>'kind'=budget_id), now_at))
          WHERE id=gate_id AND claim_token=grant_row.gate_token AND claim_token=args->>'token';
          RETURN 'true'::jsonb;
        END IF;
        IF grant_row.withdrawn_at IS NOT NULL OR grant_row.expires_at <= now_at THEN RETURN NULL; END IF;
        SELECT * INTO job FROM public.atlas_investment_discovery_runs WHERE run_id=grant_row.run_id
          AND organization_id=grant_row.organization_id AND user_id=grant_row.user_id
          AND approval_ref=grant_row.approval_ref AND authorization_expires_at=grant_row.expires_at AND status IN ('queued','running') FOR UPDATE;
        IF NOT FOUND OR (job.payload->>'ownerConfirmed'='true' AND job.payload->>'maxSecRequests'='4'
          AND job.payload #>> '{schedule,enabled}'='false') IS NOT TRUE THEN RETURN NULL; END IF;
        SELECT m.role INTO member_role FROM public.atlas_organization_memberships m
          JOIN public.atlas_organizations o ON o.id=m.organization_id AND o.status='active'
          JOIN public.atlas_users u ON u.id=m.user_id AND u.provider='netlify-identity'
          WHERE m.organization_id=grant_row.organization_id AND m.user_id=grant_row.user_id
            AND m.role IN ('owner','admin') AND m.status='active' AND m.revoked_at IS NULL
            AND u.id='netlify-identity:' || u.provider_subject AND u.role IN ('owner','admin','analyst','viewer');
        IF NOT FOUND THEN RETURN NULL; END IF;
        IF operation='inspect' THEN
          IF grant_row.started_at IS NOT NULL OR job.status <> 'queued' OR job.due_at > now_at
            OR (job.payload #>> '{cycle,pages}'='0' AND job.payload #>> '{cycle,reservedSec}'='0'
            AND job.payload #> '{cycle,checked}'='[]'::jsonb AND job.payload #> '{cycle,results}'='{}'::jsonb) IS NOT TRUE THEN RETURN NULL; END IF;
          RETURN jsonb_build_object('ready',true,'approvalReference',grant_row.approval_ref,'expiresAt',grant_row.expires_at,'cacheId',grant_row.cache_id);
        END IF;
        IF operation='acquire' THEN
          IF grant_row.started_at IS NOT NULL OR job.status <> 'queued' OR job.due_at > now_at
            OR (job.payload #>> '{cycle,pages}'='0' AND job.payload #>> '{cycle,reservedSec}'='0'
            AND job.payload #> '{cycle,checked}'='[]'::jsonb AND job.payload #> '{cycle,results}'='{}'::jsonb) IS NOT TRUE THEN RETURN NULL; END IF;
          token := gen_random_uuid()::text;
          INSERT INTO public.atlas_investment_discovery_provider_state AS gate (id,payload,expires_at,claim_token,updated_at)
            VALUES (gate_id,'{}',now_at+interval '90 seconds',token,now_at)
            ON CONFLICT (id) DO UPDATE SET expires_at=EXCLUDED.expires_at,claim_token=EXCLUDED.claim_token,updated_at=EXCLUDED.updated_at
            WHERE gate.expires_at <= now_at;
          GET DIAGNOSTICS affected = ROW_COUNT;
          IF affected <> 1 THEN RETURN NULL; END IF;
          UPDATE atlas_discovery_private.pilot_authorization SET started_at=now_at,gate_token=token WHERE singleton;
          RETURN to_jsonb(token);
        END IF;
        IF grant_row.started_at IS NULL OR NOT EXISTS (SELECT 1 FROM public.atlas_investment_discovery_provider_state
          WHERE id=gate_id AND claim_token=grant_row.gate_token AND expires_at>now_at) THEN RETURN NULL; END IF;
        IF operation='gate_current' THEN RETURN to_jsonb((args->>'token') IS NOT DISTINCT FROM grant_row.gate_token); END IF;
        IF operation='claim' THEN
          IF grant_row.claim_token IS NOT NULL OR job.status <> 'queued' OR job.due_at > now_at THEN RETURN NULL; END IF;
          token := gen_random_uuid()::text;
          UPDATE public.atlas_investment_discovery_runs SET status='running',claim_token=token,lease_until=now_at+interval '90 seconds',updated_at=now_at
            WHERE id=job.id AND run_id=job.run_id AND status='queued' AND authorization_expires_at>now_at RETURNING * INTO job;
          IF NOT FOUND THEN RETURN NULL; END IF;
          UPDATE atlas_discovery_private.pilot_authorization SET claim_token=token WHERE singleton;
          RETURN to_jsonb(job) || jsonb_build_object('token',token,'previous_status','queued',
            'scope',jsonb_build_object('organizationId',job.organization_id,'userId',job.user_id,'teamWorkspaceId',NULL));
        END IF;
        IF job.status <> 'running' OR job.lease_until IS NULL OR job.lease_until <= now_at OR job.claim_token IS NULL
          OR job.claim_token IS DISTINCT FROM grant_row.claim_token OR args->>'claimToken' IS DISTINCT FROM grant_row.claim_token THEN RETURN NULL; END IF;
        IF operation='is_current' THEN RETURN 'true'::jsonb; END IF;
        IF operation='authority' THEN RETURN jsonb_build_object('role',member_role,'user',jsonb_build_object('id',job.user_id),
          'tenantContext',jsonb_build_object('organizationId',job.organization_id,'userId',job.user_id,'teamWorkspaceId',NULL)); END IF;
        IF operation='read_cache' THEN
          IF args->>'cacheId' IS DISTINCT FROM grant_row.cache_id THEN RETURN NULL; END IF;
          SELECT payload INTO item FROM public.atlas_investment_discovery_provider_state WHERE id=grant_row.cache_id AND claim_token IS NULL AND expires_at>now_at;
          RETURN item;
        END IF;
        IF operation='reserve' THEN
          IF grant_row.reserved_sec <> 0 OR job.payload #>> '{cycle,pages}' <> '0' THEN RETURN NULL; END IF;
          -- Same shared reservation row and UTC buckets as the qualified monitor,
          -- with immutable limits for this pilot and one reservation per grant.
          WITH budget_clock AS (SELECT floor(extract(epoch FROM now_at)/60)::bigint AS minute_bucket,
            floor(extract(epoch FROM now_at)/86400)::bigint AS day_bucket)
          INSERT INTO public.atlas_operator_actions AS budget (id,status,severity,payload,created_at,updated_at)
          SELECT budget_id,'active','information',jsonb_build_object('kind',budget_id,'minute',minute_bucket,'day',day_bucket,
            'limits',jsonb_build_array(0,2,0,4),'minuteQuotes',0,'minuteSec',2,'dayQuotes',0,'daySec',2),now_at,now_at FROM budget_clock WHERE TRUE
          ON CONFLICT (id) DO UPDATE SET updated_at=EXCLUDED.updated_at, payload=EXCLUDED.payload || jsonb_build_object(
            'secCooldownUntil',budget.payload->'secCooldownUntil',
            'minuteQuotes',CASE WHEN budget.payload->'minute'=EXCLUDED.payload->'minute' THEN (budget.payload->>'minuteQuotes')::bigint ELSE 0 END,
            'dayQuotes',CASE WHEN budget.payload->'day'=EXCLUDED.payload->'day' THEN (budget.payload->>'dayQuotes')::bigint ELSE 0 END,
            'minuteSec',2 + CASE WHEN budget.payload->'minute'=EXCLUDED.payload->'minute' THEN (budget.payload->>'minuteSec')::bigint ELSE 0 END,
            'daySec',2 + CASE WHEN budget.payload->'day'=EXCLUDED.payload->'day' THEN (budget.payload->>'daySec')::bigint ELSE 0 END)
          WHERE budget.payload->>'kind'=budget_id AND budget.status='active' AND budget.updated_at<=EXCLUDED.updated_at
            AND budget.organization_id IS NULL AND budget.team_workspace_id IS NULL AND budget.user_id IS NULL
            AND (budget.payload->'limits' IS NULL OR budget.payload->'day'<EXCLUDED.payload->'day' OR budget.payload->'limits'=EXCLUDED.payload->'limits')
            AND COALESCE((budget.payload->>'secCooldownUntil')::timestamptz,'epoch'::timestamptz)<=EXCLUDED.updated_at
            AND (budget.payload->'minute'<EXCLUDED.payload->'minute' OR (budget.payload->>'minuteSec')::bigint+2<=2)
            AND (budget.payload->'day'<EXCLUDED.payload->'day' OR (budget.payload->>'daySec')::bigint+2<=4);
          GET DIAGNOSTICS affected = ROW_COUNT;
          IF affected <> 1 THEN RETURN NULL; END IF;
          UPDATE atlas_discovery_private.pilot_authorization SET reserved_sec=2 WHERE singleton;
          RETURN 'true'::jsonb;
        END IF;
        IF operation='checkpoint' THEN
          IF job.payload #>> '{cycle,pages}' <> '0' THEN RETURN NULL; END IF;
          UPDATE public.atlas_investment_discovery_runs SET payload=jsonb_set(jsonb_set(jsonb_set(payload,'{cycle,pages}','1'),
            '{cycle,reservedSec}',to_jsonb(grant_row.reserved_sec)),'{cycle,inFlight}','true'),updated_at=now_at
            WHERE id=job.id AND claim_token=grant_row.claim_token AND status='running';
          GET DIAGNOSTICS affected = ROW_COUNT;
          RETURN to_jsonb(affected=1);
        END IF;
        IF operation='cooldown' THEN
          retry_seconds := (args->>'seconds')::bigint;
          IF grant_row.reserved_sec <> 2 OR retry_seconds IS NULL OR retry_seconds < 1 OR retry_seconds > 31536000 THEN RETURN NULL; END IF;
          UPDATE public.atlas_operator_actions SET updated_at=now_at,payload=payload||jsonb_build_object('secCooldownUntil',GREATEST(
            COALESCE((payload->>'secCooldownUntil')::timestamptz,'epoch'::timestamptz),now_at+retry_seconds*interval '1 second'))
            WHERE id=budget_id AND payload->>'kind'=budget_id AND status='active' AND organization_id IS NULL AND team_workspace_id IS NULL AND user_id IS NULL;
          GET DIAGNOSTICS affected = ROW_COUNT;
          RETURN to_jsonb(affected=1);
        END IF;
        IF operation='save_cache' THEN
          item := args->'page';
          IF grant_row.reserved_sec <> 2 OR args->>'cacheId' IS DISTINCT FROM grant_row.cache_id
            OR NOT atlas_discovery_private.valid_page(item,split_part(grant_row.cache_id,':',3),2)
            OR item #>> '{snapshot,asOf}' IS DISTINCT FROM split_part(grant_row.cache_id,':',4)
            OR ((args->>'expiresAt')::timestamptz > now_at AND (args->>'expiresAt')::timestamptz <= now_at+interval '6 hours'
              AND (args->>'expiresAt')::timestamptz=(item #>> '{candidates,0,evidenceReusableUntil}')::timestamptz) IS NOT TRUE THEN RETURN NULL; END IF;
          INSERT INTO public.atlas_investment_discovery_provider_state (id,payload,expires_at,updated_at)
            VALUES (grant_row.cache_id,item,(args->>'expiresAt')::timestamptz,now_at)
            ON CONFLICT (id) DO UPDATE SET payload=EXCLUDED.payload,expires_at=EXCLUDED.expires_at,updated_at=EXCLUDED.updated_at WHERE atlas_investment_discovery_provider_state.expires_at <= now_at;
          RETURN 'true'::jsonb;
        END IF;
        IF operation='finish' THEN
          result_status := args->>'status';
          IF result_status NOT IN ('queued','paused','failed','disabled') OR result_status IS NULL THEN RETURN NULL; END IF;
          item := args #> '{payload,cycle}';
          checked_result := item->'checked';
          IF (item->>'reservedSec'=grant_row.reserved_sec::text AND item->>'pages'=job.payload #>> '{cycle,pages}'
            AND item->>'inFlight'='false' AND jsonb_typeof(checked_result)='array' AND jsonb_array_length(checked_result)<=1
            AND (item->>'reportedSecCeiling')::integer BETWEEN 0 AND grant_row.reserved_sec AND item->'changes'='[]'::jsonb
            AND item->'qualificationChanges'='[]'::jsonb) IS NOT TRUE THEN RETURN NULL; END IF;
          IF jsonb_array_length(checked_result)=1 THEN
            IF (checked_result->>0) IS DISTINCT FROM split_part(grant_row.cache_id,':',3)
              OR jsonb_typeof(item->'results') IS DISTINCT FROM 'object' OR ((item->'results')-'top100'::text) <> '{}'::jsonb
              OR NOT atlas_discovery_private.valid_page(item #> '{results,top100}',split_part(grant_row.cache_id,':',3),grant_row.reserved_sec)
              OR item #>> '{results,top100,snapshot,asOf}' IS DISTINCT FROM split_part(grant_row.cache_id,':',4) THEN RETURN NULL; END IF;
          ELSIF item->'results' IS DISTINCT FROM '{}'::jsonb THEN
            -- A bounded provider pause/refresh can return an empty page. Retain
            -- only the notice and reservation when nothing was screened.
            IF (jsonb_typeof(item->'results')='object' AND ((item->'results')-'top100'::text)='{}'::jsonb
              AND item #>> '{results,top100,universe}'='top100' AND item #>> '{results,top100,offset}'='0'
              AND item #>> '{results,top100,status}' IN ('PROVIDER_PAUSED','REFRESH_REQUIRED')
              AND item #> '{results,top100,candidates}'='[]'::jsonb
              AND item #>> '{results,top100,boundaries,researchOnly}'='true'
              AND item #>> '{results,top100,boundaries,recommendationAuthority}'='false'
              AND item #>> '{results,top100,boundaries,governedTradingAuthority}'='false'
              AND item #>> '{results,top100,boundaries,liveBrokerExecution}'='NEVER'
              AND item #>> '{results,top100,providerBudget,quoteRequests}'='0') IS NOT TRUE THEN RETURN NULL; END IF;
            item := jsonb_set(item,'{results}','{}'::jsonb);
          END IF;
          -- Persist only validated result/progress fields, not arbitrary job or authorization parameters.
          UPDATE public.atlas_investment_discovery_runs SET status=result_status,
            payload=jsonb_set(payload,'{cycle}',payload->'cycle'||jsonb_build_object('checked',checked_result,'results',item->'results',
              'reportedSecCeiling',(item->>'reportedSecCeiling')::integer,'notice',left(item->>'notice',240),'updatedAt',floor(extract(epoch FROM now_at)*1000)::bigint,'inFlight',false)),
            due_at=GREATEST(now_at+interval '2 seconds',COALESCE((SELECT (payload->>'secCooldownUntil')::timestamptz FROM public.atlas_operator_actions WHERE id=budget_id AND payload->>'kind'=budget_id),now_at)),
            updated_at=now_at,claim_token=NULL,lease_until=NULL WHERE id=job.id AND claim_token=grant_row.claim_token AND status='running';
          GET DIAGNOSTICS affected = ROW_COUNT;
          RETURN to_jsonb(affected=1);
        END IF;
        RETURN NULL;
      END $function$`,
    `REVOKE ALL ON FUNCTION atlas_discovery_private.pilot_call(text,text,jsonb) FROM PUBLIC`,
    `GRANT USAGE ON SCHEMA atlas_discovery_private TO atlas_discovery_pilot`,
    `GRANT EXECUTE ON FUNCTION atlas_discovery_private.pilot_call(text,text,jsonb) TO atlas_discovery_pilot`,
    // Existing PUBLIC privileges must not implicitly grant the fresh role an
    // application table or an elevated function. Abort instead of revoking
    // permissions used by existing application roles.
    `DO $preflight$ BEGIN
      IF has_database_privilege('atlas_discovery_pilot',current_database(),'CREATE')
        OR EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema'
          AND has_schema_privilege('atlas_discovery_pilot',n.oid,'CREATE'))
        OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
          WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' AND c.relkind IN ('r','p','v','m','f','S')
          AND (c.relowner=(SELECT oid FROM pg_roles WHERE rolname='atlas_discovery_pilot')
            OR EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee=0 OR a.grantee=(SELECT oid FROM pg_roles WHERE rolname='atlas_discovery_pilot'))
            OR EXISTS (SELECT 1 FROM pg_attribute col CROSS JOIN LATERAL aclexplode(col.attacl) a WHERE col.attrelid=c.oid
              AND (a.grantee=0 OR a.grantee=(SELECT oid FROM pg_roles WHERE rolname='atlas_discovery_pilot')))))
        OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid
          WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname NOT IN ('information_schema','atlas_discovery_private')
            AND p.prosecdef AND has_function_privilege('atlas_discovery_pilot',p.oid,'EXECUTE')) THEN
        RAISE EXCEPTION 'Existing grants prevent least-privilege discovery access';
      END IF;
    END $preflight$`,
  ]),
})
