import { DISCOVERY_CYCLE_TARGETS } from '../discovery/researchUniverse.js'
import { getBroadMarketIdentity } from '../research/broadMarketUniverse.js'
import { getFundamentalResearchIdentity } from '../research/fundamentalIssuerRegistry.js'
import { ANNUAL_FINANCIAL_MONITOR_METRICS, DISCOVERY_MATERIAL_CHANGES, SHARE_COUNT_REVIEW_THRESHOLD,
  DISCOVERY_DEBT_INCREASE_PERCENT, DISCOVERY_MODELED_VALUE_CHANGE_PERCENT, DISCOVERY_NOTIFICATION_PREFIX } from '../research/financialMonitoringPolicy.js'
import { INVESTMENT_THESIS_EXIT_RULE } from '../research/investmentThesisExitRule.js'

const identities = Object.fromEntries(DISCOVERY_CYCLE_TARGETS.flatMap(({ symbol, universe }) => {
  const identity = universe === 'top100' ? getBroadMarketIdentity(symbol) : getFundamentalResearchIdentity(symbol)
  return identity && !identity.screeningBlocked && /^\d{10}$/.test(identity.cik) ? [[symbol, identity.cik]] : []
}))
const metricPolicy = ANNUAL_FINANCIAL_MONITOR_METRICS.map(({ key, label, minimumDeclinePercent }) => [key, label, minimumDeclinePercent])
const marginPolicy = Object.entries(DISCOVERY_MATERIAL_CHANGES)
const p = 'atlas_discovery_private'

export const DISCOVERY_NOTIFICATION_MIGRATION = Object.freeze({
  id: '202612210003_discovery_change_notifications',
  description: 'Owner-authorized completed discovery baselines and scoped research change notifications.',
  statements: Object.freeze([
    `CREATE TABLE ${p}.discovery_notification_baseline (
      job_id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL,
      enabled boolean NOT NULL DEFAULT false, approval_ref text, authorization_expires_at timestamptz, enabled_at timestamptz, disabled_at timestamptz, baseline_run_id text,
      baseline_at timestamptz, baseline jsonb, last_completed_at timestamptz,
      last_delivered integer NOT NULL DEFAULT 0 CHECK(last_delivered BETWEEN 0 AND 110),
      CHECK ((baseline IS NULL AND baseline_run_id IS NULL AND baseline_at IS NULL) OR
        (jsonb_typeof(baseline)='object' AND baseline_run_id IS NOT NULL AND baseline_at IS NOT NULL AND octet_length(baseline::text)<=2097152)),
      CHECK (NOT enabled OR (approval_ref IS NOT NULL AND authorization_expires_at IS NOT NULL AND enabled_at IS NOT NULL AND enabled_at<authorization_expires_at AND disabled_at IS NULL))
    )`,
    `REVOKE ALL ON TABLE ${p}.discovery_notification_baseline FROM PUBLIC, atlas_discovery_pilot, atlas_discovery_recurring`,
    `CREATE FUNCTION ${p}.notification_candidates(cycle jsonb, manifest jsonb) RETURNS jsonb LANGUAGE sql STABLE
      SET search_path=pg_catalog,pg_temp AS $fn$
      SELECT CASE WHEN jsonb_typeof(cycle->'checked')='array' AND jsonb_array_length(cycle->'checked')=110
        AND jsonb_typeof(manifest)='array' AND jsonb_array_length(manifest)=110
        AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(manifest) t WHERE NOT (cycle->'checked' ? (t->>'symbol')))
        AND count(*)=110 AND count(DISTINCT c->>'symbol')=110
        THEN jsonb_object_agg(c->>'symbol',c) ELSE NULL END
      FROM jsonb_each(cycle->'results') r CROSS JOIN LATERAL jsonb_array_elements(r.value->'candidates') c
      WHERE cycle->'checked' ? (c->>'symbol') AND EXISTS(SELECT 1 FROM jsonb_array_elements(manifest) t
        WHERE t->>'symbol'=c->>'symbol' AND t->>'universe'=r.key)
      $fn$`,
    `REVOKE ALL ON FUNCTION ${p}.notification_candidates(jsonb,jsonb) FROM PUBLIC,atlas_discovery_pilot,atlas_discovery_recurring`,
    `CREATE FUNCTION ${p}.notification_sec_source(cik text, url text) RETURNS boolean LANGUAGE sql IMMUTABLE
      SET search_path=pg_catalog,pg_temp AS $fn$
      SELECT COALESCE(cik~'^[0-9]{10}$' AND length(url)<=500 AND position('..' in url)=0 AND url~('^https://www[.]sec[.]gov/Archives/edgar/data/'||ltrim(cik,'0')||'/[0-9]{18}/[A-Za-z0-9._-]+$'),false)
      $fn$`,
    `REVOKE ALL ON FUNCTION ${p}.notification_sec_source(text,text) FROM PUBLIC,atlas_discovery_pilot,atlas_discovery_recurring`,
    `CREATE FUNCTION ${p}.notification_current(c jsonb, at_time timestamptz, cik text) RETURNS boolean LANGUAGE plpgsql STABLE
      SET search_path=pg_catalog,pg_temp AS $fn$ BEGIN
      RETURN COALESCE(c->>'cik'=cik AND c->>'freshness'='FRESH' AND c->>'stage' IN('SCREENED','RESEARCH_QUALIFIED')
        AND (c->>'asOf')::date<=at_time::date AND (c->>'retrievedAt')::timestamptz<=at_time
        AND (c->>'expiresAt')::timestamptz>at_time AND (c->>'evidenceReusableUntil')::timestamptz>at_time
        AND ${p}.notification_sec_source(cik,c->>'sourceUrl'),false);
      EXCEPTION WHEN data_exception THEN RETURN false; END $fn$`,
    `REVOKE ALL ON FUNCTION ${p}.notification_current(jsonb,timestamptz,text) FROM PUBLIC,atlas_discovery_pilot,atlas_discovery_recurring`,
    `CREATE FUNCTION ${p}.notification_annual(period jsonb, cik text, at_time timestamptz) RETURNS boolean LANGUAGE plpgsql STABLE
      SET search_path=pg_catalog,pg_temp AS $fn$ BEGIN
      RETURN COALESCE((period->>'end')::date-(period->>'start')::date BETWEEN 350 AND 380
        AND period->>'form' IN ('10-K','10-K/A','20-F','20-F/A') AND (period->>'filed')::date BETWEEN (period->>'end')::date AND at_time::date
        AND period->>'accessionNumber'~'^[0-9]{10}-[0-9]{2}-[0-9]{6}$'
        AND ${p}.notification_sec_source(cik,period->>'sourceUrl')
        AND split_part(period->>'sourceUrl','/',8)=replace(period->>'accessionNumber','-',''),false);
      EXCEPTION WHEN data_exception THEN RETURN false; END $fn$`,
    `REVOKE ALL ON FUNCTION ${p}.notification_annual(jsonb,text,timestamptz) FROM PUBLIC,atlas_discovery_pilot,atlas_discovery_recurring`,
    `CREATE FUNCTION ${p}.notification_event(kind text,label text,before_value text,after_value text,unit text,before_date text,after_date text,before_source text,after_source text,why text)
      RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $fn$
      SELECT jsonb_build_object('kind',kind,'label',label,'previous',jsonb_build_object('value',before_value,'unit',unit,'period',before_date,'sourceUrl',before_source),
        'current',jsonb_build_object('value',after_value,'unit',unit,'period',after_date,'sourceUrl',after_source),'why',why)
      $fn$`,
    `REVOKE ALL ON FUNCTION ${p}.notification_event(text,text,text,text,text,text,text,text,text,text) FROM PUBLIC,atlas_discovery_pilot,atlas_discovery_recurring`,
    `CREATE FUNCTION ${p}.notification_changes(previous jsonb,current_evidence jsonb,prior_at timestamptz,now_at timestamptz,cik text) RETURNS jsonb
      LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
      DECLARE result jsonb:='[]'; prior_valid boolean; old_year jsonb; new_year jsonb; restated_year jsonb;
        o jsonb; n jsonb; metric text; label text; threshold numeric; old_value numeric; new_value numeric; change numeric;
        old_url text; new_url text; comparable boolean; old_valuation jsonb; new_valuation jsonb; unit text; old_period text; new_period text; why text;
        old_debt jsonb; new_debt jsonb; debt_valid boolean; annual_aligned boolean; revised boolean;
      BEGIN
        IF previous IS NULL OR previous->>'symbol' IS DISTINCT FROM current_evidence->>'symbol'
          OR previous->>'cik' IS DISTINCT FROM cik OR NOT ${p}.notification_current(current_evidence,now_at,cik) THEN RETURN result; END IF;
        prior_valid:=${p}.notification_current(previous,prior_at,cik);
        new_url:=current_evidence->>'sourceUrl'; old_url:=CASE WHEN prior_valid THEN previous->>'sourceUrl' END;
        IF NOT prior_valid THEN
          result:=result||${p}.notification_event('EVIDENCE_AVAILABLE','Issuer evidence','Unavailable','Available','classification',previous->>'asOf',current_evidence->>'asOf',old_url,new_url,'Current issuer-bound evidence is available for review. This is an evidence change.');
        END IF;
        IF previous->>'stage' IS DISTINCT FROM 'RESEARCH_QUALIFIED' AND current_evidence->>'stage'='RESEARCH_QUALIFIED' THEN
          result:=result||${p}.notification_event('RESEARCH_QUALIFIED','Research classification',previous->>'stage','RESEARCH_QUALIFIED','classification',previous->>'asOf',current_evidence->>'asOf',old_url,new_url,'The company now qualifies for deeper research. Valuation, price and eligibility checks remain separate.');
        END IF;
        IF prior_valid AND previous->>'stage'='RESEARCH_QUALIFIED' AND current_evidence->>'stage'='SCREENED'
          AND (current_evidence->>'asOf')::date>(previous->>'asOf')::date THEN
          result:=result||${p}.notification_event('RESEARCH_WITHHELD','Research classification','RESEARCH_QUALIFIED','SCREENED','classification',previous->>'asOf',current_evidence->>'asOf',old_url,new_url,'A newer filing no longer supports the previous research qualification. Review evidence gaps.');
        END IF;
        old_valuation:=previous->'valuationSummary'; new_valuation:=current_evidence->'valuationSummary';
        IF current_evidence->>'valuationStatus'='VALUATION_QUALIFIED' AND new_valuation->>'sourceUrl'=new_url
          AND new_valuation->>'periodEnd'=current_evidence->>'asOf' AND new_valuation#>>'{range,unit}'='USD/share'
          AND jsonb_typeof(new_valuation#>'{range,base}')='number' AND (new_valuation#>>'{range,base}')::numeric>0
          AND jsonb_typeof(new_valuation#>'{range,low}')='number' AND jsonb_typeof(new_valuation#>'{range,high}')='number'
          AND (new_valuation#>>'{range,low}')::numeric>0 AND (new_valuation#>>'{range,low}')::numeric<=(new_valuation#>>'{range,base}')::numeric
          AND (new_valuation#>>'{range,base}')::numeric<=(new_valuation#>>'{range,high}')::numeric
          AND COALESCE(new_valuation->>'assumptionProfileVersion','')<>'' THEN
          IF previous->>'valuationStatus' IS DISTINCT FROM 'VALUATION_QUALIFIED' THEN
            result:=result||${p}.notification_event('VALUATION_QUALIFIED','Modeled valuation',previous->>'valuationStatus',new_valuation#>>'{range,base}','USD/share',previous->>'asOf',current_evidence->>'asOf',old_url,new_url,'A qualified modeled base value is available. Review assumptions and obtain a current qualifying quote.');
          ELSIF prior_valid AND old_valuation->>'sourceUrl'=old_url AND old_valuation->>'periodEnd'=previous->>'asOf'
            AND (current_evidence->>'asOf')::date>(previous->>'asOf')::date AND old_valuation#>>'{range,unit}'='USD/share'
            AND old_valuation->>'assumptionProfileVersion'=new_valuation->>'assumptionProfileVersion' AND old_valuation->>'method'=new_valuation->>'method'
            AND jsonb_typeof(old_valuation#>'{range,base}')='number' AND (old_valuation#>>'{range,base}')::numeric>0 THEN
            old_value:=(old_valuation#>>'{range,base}')::numeric; new_value:=(new_valuation#>>'{range,base}')::numeric;
            IF abs(new_value/old_value-1)*100>=${DISCOVERY_MODELED_VALUE_CHANGE_PERCENT} THEN
              result:=result||${p}.notification_event('VALUATION_CHANGED','Modeled base value',old_value::text,new_value::text,'USD/share',previous->>'asOf',current_evidence->>'asOf',old_url,new_url,'The same qualified valuation model changed by at least ${DISCOVERY_MODELED_VALUE_CHANGE_PERCENT}%. Review the inputs and scenarios.');
            END IF;
          END IF;
        ELSIF prior_valid AND previous->>'valuationStatus'='VALUATION_QUALIFIED' AND current_evidence->>'valuationStatus' IS DISTINCT FROM 'VALUATION_QUALIFIED'
          AND (current_evidence->>'asOf')::date>(previous->>'asOf')::date THEN
          result:=result||${p}.notification_event('VALUATION_WITHHELD','Modeled valuation','VALUATION_QUALIFIED',current_evidence->>'valuationStatus','classification',previous->>'asOf',current_evidence->>'asOf',old_url,new_url,'Newer evidence no longer supports the prior valuation qualification. Review the evidence and model requirements.');
        END IF;
        old_year:=previous#>'{comparisonEvidence,fiscalYears,0}'; new_year:=current_evidence#>'{comparisonEvidence,fiscalYears,0}';
        restated_year:=current_evidence#>'{comparisonEvidence,fiscalYears,1}';
        old_debt:=previous#>'{comparisonEvidence,balance,debt}'; new_debt:=current_evidence#>'{comparisonEvidence,balance,debt}';
        debt_valid:=COALESCE(jsonb_typeof(new_debt->'value')='number' AND new_debt->>'unit'='USD' AND (new_debt->>'value')::numeric>=0
          AND COALESCE(new_debt->>'concept','')<>'' AND COALESCE(new_debt->>'taxonomy','')<>'' AND new_debt->>'start' IS NULL
          AND (new_debt->>'filed')::date BETWEEN (new_debt->>'end')::date AND now_at::date
          AND ${p}.notification_sec_source(cik,new_debt->>'sourceUrl') AND split_part(new_debt->>'sourceUrl','/',8)=replace(new_debt->>'accessionNumber','-',''),false);
        comparable:=prior_valid AND previous->>'comparisonIndustry'~'^[0-9]{2}$' AND previous->>'comparisonIndustry'=current_evidence->>'comparisonIndustry'
          AND COALESCE(previous->>'cashExpenditureBasis','')<>'' AND previous->>'cashExpenditureBasis'=current_evidence->>'cashExpenditureBasis';
        IF NOT COALESCE(comparable,false) THEN RETURN result; END IF;
        -- A missing observation can become available before the entire issuer
        -- qualifies. Only cite a newly supported, aligned observation.
        IF (previous->'comparisonEvidence' IS NULL OR previous->'comparisonEvidence'='null'::jsonb OR previous#>>'{comparisonEvidence,cik}'=cik)
          AND current_evidence#>>'{comparisonEvidence,cik}'=cik
          AND ${p}.notification_annual(new_year,cik,now_at) AND new_year->>'sourceUrl'=new_url AND new_year->>'end'=current_evidence->>'asOf'
          AND (new_year->>'end')::date>=(previous->>'asOf')::date THEN
          FOR metric,label IN SELECT v.key,v.label FROM jsonb_to_recordset('${JSON.stringify(metricPolicy.map(([key,label])=>({key,label})).concat([{key:'weightedAverageDilutedShares',label:'Diluted share count'}]))}'::jsonb) v(key text,label text) LOOP
            o:=old_year#>ARRAY['facts',metric]; n:=new_year#>ARRAY['facts',metric]; unit:=CASE WHEN metric='weightedAverageDilutedShares' THEN 'shares' ELSE 'USD' END;
            IF (o IS NULL OR o='null'::jsonb) AND jsonb_typeof(n->'value')='number' AND n->>'unit'=unit AND COALESCE(n->>'taxonomy','')<>'' AND COALESCE(n->>'concept','')<>''
              AND (metric<>'weightedAverageDilutedShares' OR (n->>'value')::numeric>0) THEN
              result:=result||${p}.notification_event('EVIDENCE_AVAILABLE',label,'Unavailable',n->>'value',unit,previous->>'asOf',new_year->>'end',old_url,new_url,'A previously missing aligned annual observation is now available. Review the financial evidence and remaining gaps.');
            END IF;
          END LOOP;
          IF (old_debt IS NULL OR old_debt='null'::jsonb) AND debt_valid THEN
            result:=result||${p}.notification_event('EVIDENCE_AVAILABLE','Reported debt','Unavailable',new_debt->>'value','USD',previous->>'asOf',new_debt->>'end',old_url,new_debt->>'sourceUrl','Previously missing aligned debt evidence is available. Review borrowing and financing obligations.');
          END IF;
        END IF;
        IF previous->>'stage'<>'RESEARCH_QUALIFIED' OR current_evidence->>'stage'<>'RESEARCH_QUALIFIED' THEN RETURN result; END IF;
        annual_aligned:=COALESCE(previous#>>'{comparisonEvidence,cik}'=cik AND current_evidence#>>'{comparisonEvidence,cik}'=cik
          AND ${p}.notification_annual(old_year,cik,prior_at) AND ${p}.notification_annual(new_year,cik,now_at)
          AND old_year->>'sourceUrl'=old_url AND new_year->>'sourceUrl'=new_url
          AND old_year->>'end'=previous->>'asOf' AND new_year->>'end'=current_evidence->>'asOf'
          ,false);
        revised:=annual_aligned AND old_year->>'start'=new_year->>'start' AND old_year->>'end'=new_year->>'end'
          AND (new_year->>'filed')::date>(old_year->>'filed')::date AND old_year->>'accessionNumber'<>new_year->>'accessionNumber';
        IF annual_aligned AND (revised OR (${p}.notification_annual(restated_year,cik,now_at)
          AND (new_year->>'start')::date=(old_year->>'end')::date+1 AND restated_year->>'end'=old_year->>'end' AND restated_year->>'start'=old_year->>'start')) THEN
          FOR metric,label,threshold IN SELECT v.key,v.label,v.threshold FROM jsonb_to_recordset('${JSON.stringify(metricPolicy.map(([key,label,threshold])=>({key,label,threshold})).concat([{key:'weightedAverageDilutedShares',label:'Diluted share count',threshold:SHARE_COUNT_REVIEW_THRESHOLD}]))}'::jsonb) v(key text,label text,threshold numeric) LOOP
            o:=old_year#>ARRAY['facts',metric]; n:=new_year#>ARRAY['facts',metric];
            unit:=CASE WHEN metric='weightedAverageDilutedShares' THEN 'shares' ELSE 'USD' END;
            IF jsonb_typeof(o->'value')='number' AND jsonb_typeof(n->'value')='number' AND o->>'unit'=unit AND n->>'unit'=unit
              AND COALESCE(o->>'taxonomy','')<>'' AND o->>'taxonomy'=n->>'taxonomy' AND COALESCE(o->>'concept','')<>'' AND o->>'concept'=n->>'concept'
              AND (revised OR (restated_year#>ARRAY['facts',metric,'value']=o->'value' AND restated_year#>>ARRAY['facts',metric,'unit']=unit
              AND restated_year#>>ARRAY['facts',metric,'concept']=o->>'concept' AND restated_year#>>ARRAY['facts',metric,'taxonomy']=o->>'taxonomy')) THEN
              old_value:=(o->>'value')::numeric; new_value:=(n->>'value')::numeric;
              IF old_value>0 THEN
                change:=(new_value/old_value-1)*100;
                IF (metric='weightedAverageDilutedShares' AND new_value>0 AND change>=threshold) OR (metric<>'weightedAverageDilutedShares' AND abs(change)>=threshold) THEN
                  why:=CASE WHEN revised THEN 'A later filing revised a material figure for the same fiscal period. Review the correction before interpreting financial trends.' WHEN metric='weightedAverageDilutedShares' THEN 'Share count increased materially. Review dilution and the cause.' WHEN change<0 THEN 'Annual financial performance deteriorated materially. Review sustainability and thesis risk.' ELSE 'Annual financial performance improved materially. Review sustainability.' END;
                  result:=result||${p}.notification_event(CASE WHEN revised THEN 'FINANCIAL_REVISION' WHEN metric='weightedAverageDilutedShares' THEN 'DILUTION' WHEN change<0 THEN 'FINANCIAL_DECLINE' ELSE 'FINANCIAL_IMPROVEMENT' END,label,old_value::text,new_value::text,unit,old_year->>'end',new_year->>'end',old_url,new_url,why);
                END IF;
              ELSIF metric IN ('operatingIncome','netIncome','freeCashFlow') AND old_value<0 AND new_value>0 THEN
                result:=result||${p}.notification_event(CASE WHEN revised THEN 'FINANCIAL_REVISION' ELSE 'FINANCIAL_IMPROVEMENT' END,label,old_value::text,new_value::text,unit,old_year->>'end',new_year->>'end',old_url,new_url,CASE WHEN revised THEN 'A later filing revised a loss into a positive value for the same fiscal period. Review the correction.' ELSE 'Annual results moved from a loss to a positive value. Review the causes and sustainability.' END);
              END IF;
            END IF;
          END LOOP;
        END IF;
        FOR metric,threshold IN SELECT key,value::numeric FROM jsonb_each_text('${JSON.stringify(Object.fromEntries(marginPolicy))}'::jsonb) LOOP
          o:=previous#>ARRAY['metrics',metric]; n:=current_evidence#>ARRAY['metrics',metric];
          old_period:=o->>'end'; new_period:=n->>'end'; unit:=CASE WHEN metric='debtToEquity' THEN 'ratio' ELSE 'percent' END;
          IF jsonb_typeof(o->'value')='number' AND jsonb_typeof(n->'value')='number' AND o->>'unit'=unit AND n->>'unit'=unit
            AND ${p}.notification_sec_source(cik,o->>'sourceUrl') AND ${p}.notification_sec_source(cik,n->>'sourceUrl') AND new_period::date>old_period::date
            AND (CASE WHEN metric='debtToEquity' THEN o->>'start' IS NULL AND n->>'start' IS NULL AND (o->>'value')::numeric>=0 AND (n->>'value')::numeric>=0
              ELSE annual_aligned AND ${p}.notification_annual(restated_year,cik,now_at) AND restated_year->>'end'=old_period AND new_year->>'end'=new_period
              AND old_period::date-(o->>'start')::date BETWEEN 350 AND 380 AND new_period::date-(n->>'start')::date BETWEEN 350 AND 380
              AND (n->>'start')::date=old_period::date+1 AND (CASE WHEN metric='revenueGrowth' THEN restated_year#>'{growth,revenue,value}' ELSE restated_year#>ARRAY['ratios',metric,'value'] END)=o->'value' END) THEN
            old_value:=(o->>'value')::numeric; new_value:=(n->>'value')::numeric; change:=new_value-old_value;
            IF abs(change)>=threshold THEN
              result:=result||${p}.notification_event('FINANCIAL_RATIO_CHANGE',CASE metric WHEN 'debtToEquity' THEN 'Debt to equity' WHEN 'freeCashFlowMargin' THEN 'Free cash flow margin' WHEN 'operatingMargin' THEN 'Operating margin' ELSE 'Revenue growth' END,old_value::text,new_value::text,unit,old_period,new_period,o->>'sourceUrl',n->>'sourceUrl',CASE WHEN (metric='debtToEquity' AND change>0) OR (metric<>'debtToEquity' AND change<0) THEN 'A material financial ratio deterioration merits closer review.' ELSE 'A material ratio improvement merits a sustainability review.' END);
            END IF;
          END IF;
        END LOOP;
        o:=previous#>'{comparisonEvidence,balance,debt}'; n:=current_evidence#>'{comparisonEvidence,balance,debt}';
        IF jsonb_typeof(o->'value')='number' AND jsonb_typeof(n->'value')='number' AND o->>'unit'='USD' AND n->>'unit'='USD'
          AND COALESCE(o->>'concept','')<>'' AND o->>'concept'=n->>'concept' AND COALESCE(o->>'taxonomy','')<>'' AND o->>'taxonomy'=n->>'taxonomy'
          AND o->>'start' IS NULL AND n->>'start' IS NULL
          AND (o->>'filed')::date BETWEEN (o->>'end')::date AND prior_at::date AND (n->>'filed')::date BETWEEN (n->>'end')::date AND now_at::date
          AND split_part(o->>'sourceUrl','/',8)=replace(o->>'accessionNumber','-','') AND split_part(n->>'sourceUrl','/',8)=replace(n->>'accessionNumber','-','')
          AND ${p}.notification_sec_source(cik,o->>'sourceUrl') AND ${p}.notification_sec_source(cik,n->>'sourceUrl')
          AND (n->>'end')::date>(o->>'end')::date THEN
          old_value:=(o->>'value')::numeric; new_value:=(n->>'value')::numeric;
          IF old_value>0 AND (new_value/old_value-1)*100>=${DISCOVERY_DEBT_INCREASE_PERCENT} THEN
            result:=result||${p}.notification_event('DEBT_INCREASE','Reported debt',old_value::text,new_value::text,'USD',o->>'end',n->>'end',o->>'sourceUrl',n->>'sourceUrl','Aligned reported debt increased materially. Review liquidity and financing obligations.');
          END IF;
        END IF;
        RETURN result;
      EXCEPTION WHEN data_exception THEN RETURN '[]'::jsonb; END $fn$`,
    `REVOKE ALL ON FUNCTION ${p}.notification_changes(jsonb,jsonb,timestamptz,timestamptz,text) FROM PUBLIC,atlas_discovery_pilot,atlas_discovery_recurring`,
    // A completed discovery packet has annual financial observations but not the
    // new annual filing narrative/hash required by the formal reviewed exit rule.
    `CREATE FUNCTION ${p}.notification_thesis_review(current_evidence jsonb,previous jsonb,scope_org text,scope_user text,at_time timestamptz,cik text) RETURNS jsonb
      LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
      DECLARE reviewed jsonb; latest jsonb; earlier jsonb; review_date timestamptz; facts jsonb; prior_facts jsonb;
      BEGIN
        IF previous IS NULL OR NOT ${p}.notification_current(current_evidence,at_time,cik)
          OR previous->>'cik' IS DISTINCT FROM cik OR NOT ((current_evidence->>'asOf')::date>(previous->>'asOf')::date) THEN RETURN '[]'; END IF;
        SELECT payload INTO reviewed FROM public.atlas_operator_actions
          WHERE organization_id=scope_org AND user_id=scope_user AND team_workspace_id IS NULL AND status='saved'
            AND payload->>'kind'='long-term-investment-thesis-version-v1' AND payload->>'accountId'='fidelity-roth-ira'
            AND payload->>'decisionDomain'='LONG_TERM_INVESTMENT' AND payload->>'symbol'=current_evidence->>'symbol'
          ORDER BY created_at DESC,id DESC LIMIT 1;
        IF reviewed IS NULL OR reviewed->>'reviewedByUserId' IS DISTINCT FROM scope_user OR reviewed#>>'{thesis,status}' IS DISTINCT FROM 'DRAFT_EVIDENCE_ONLY'
          OR reviewed#>>'{thesis,issuer,cik}' IS DISTINCT FROM cik OR reviewed#>>'{thesis,symbol}' IS DISTINCT FROM current_evidence->>'symbol'
          OR reviewed#>>'{thesis,exitRule,id}' IS DISTINCT FROM '${INVESTMENT_THESIS_EXIT_RULE.id}' OR COALESCE(reviewed#>>'{thesis,reviewFingerprint}','')='' THEN RETURN '[]'; END IF;
        review_date:=(reviewed->>'reviewedAt')::timestamptz;
        latest:=current_evidence#>'{comparisonEvidence,fiscalYears,0}'; earlier:=current_evidence#>'{comparisonEvidence,fiscalYears,1}';
        facts:=latest->'facts'; prior_facts:=earlier->'facts';
        IF NOT COALESCE(${p}.notification_annual(latest,cik,at_time) AND ${p}.notification_annual(earlier,cik,at_time)
          AND latest->>'form' IN ('10-K','10-K/A') AND earlier->>'form' IN ('10-K','10-K/A')
          AND latest->>'sourceUrl'=current_evidence->>'sourceUrl' AND latest->>'end'=current_evidence->>'asOf'
          AND (latest->>'start')::date=(earlier->>'end')::date+1 AND (earlier->>'end')::date>review_date::date
          AND current_evidence#>>'{comparisonEvidence,cik}'=cik AND review_date<=at_time
          AND EXISTS(SELECT FROM jsonb_array_elements(reviewed#>'{thesis,facts}') f WHERE f->>'key'='freeCashFlow' AND f->>'unit'='USD' AND (f->>'value')::numeric>0 AND (f#>>'{evidence,filed}')::timestamptz<=review_date)
          AND NOT EXISTS(SELECT FROM (VALUES(facts->'freeCashFlow'),(facts->'operatingIncome'),(prior_facts->'freeCashFlow'),(prior_facts->'operatingIncome')) v(f)
            WHERE f IS NULL OR jsonb_typeof(f->'value') IS DISTINCT FROM 'number' OR f->>'unit' IS DISTINCT FROM 'USD' OR (f->>'value')::numeric>=0)
          AND facts#>>'{freeCashFlow,concept}'=prior_facts#>>'{freeCashFlow,concept}' AND facts#>>'{operatingIncome,concept}'=prior_facts#>>'{operatingIncome,concept}'
          AND facts#>>'{freeCashFlow,taxonomy}'=prior_facts#>>'{freeCashFlow,taxonomy}' AND facts#>>'{operatingIncome,taxonomy}'=prior_facts#>>'{operatingIncome,taxonomy}',false) THEN RETURN '[]'; END IF;
        RETURN jsonb_build_array(${p}.notification_event('THESIS_REVIEW_REQUIRED','Reviewed thesis distress condition',
          'Negative operating income and free cash flow','Negative operating income and free cash flow','annual evidence',earlier->>'end',latest->>'end',earlier->>'sourceUrl',latest->>'sourceUrl',
          'Two consecutive annual losses after the reviewed thesis may breach its exit rule. A current matching filing document and human review are required before formal invalidation.'));
      EXCEPTION WHEN data_exception THEN RETURN '[]'::jsonb; END $fn$`,
    `REVOKE ALL ON FUNCTION ${p}.notification_thesis_review(jsonb,jsonb,text,text,timestamptz,text) FROM PUBLIC,atlas_discovery_pilot,atlas_discovery_recurring`,
    // Initialize from the already completed authoritative discovery. Never send
    // notices during migration. Subsequent grants require explicit Owner opt-in.
    `INSERT INTO ${p}.discovery_notification_baseline(job_id,organization_id,user_id,baseline_run_id,baseline_at,baseline)
      SELECT j.id,j.organization_id,j.user_id,j.run_id,t.completed_at,c.snapshot
      FROM ${p}.recurring_authorization a JOIN public.atlas_investment_discovery_runs j ON j.id=a.job_id AND j.run_id=a.run_id AND j.organization_id=a.organization_id AND j.user_id=a.user_id
      CROSS JOIN LATERAL (SELECT ${p}.notification_candidates(j.payload->'cycle',a.manifest) AS snapshot) c
      CROSS JOIN LATERAL (SELECT CASE WHEN j.payload#>>'{cycle,updatedAt}'~'^[0-9]{13}$' THEN to_timestamp((j.payload#>>'{cycle,updatedAt}')::double precision/1000) END AS completed_at) t
      WHERE j.status='completed' AND j.approval_ref=a.approval_ref AND t.completed_at<=j.updated_at AND t.completed_at<=statement_timestamp()
        AND c.snapshot IS NOT NULL AND octet_length(c.snapshot::text)<=2097152 ON CONFLICT(job_id) DO NOTHING`,
    `CREATE FUNCTION ${p}.notify_completed_discovery() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
      DECLARE grant_row ${p}.recurring_authorization%ROWTYPE; baseline_row ${p}.discovery_notification_baseline%ROWTYPE;
        snapshot jsonb; candidate jsonb; prior jsonb; events jsonb; symbol text; cik text; severity text; preferences jsonb; notice_id text; stamped timestamptz:=statement_timestamp(); delivered integer:=0;
        issuer_map constant jsonb:='${JSON.stringify(identities)}'::jsonb;
      BEGIN
        IF session_user<>'atlas_discovery_recurring' THEN RETURN NEW; END IF;
        SELECT * INTO grant_row FROM ${p}.recurring_authorization WHERE singleton AND job_id=NEW.id AND run_id=NEW.run_id
          AND organization_id=NEW.organization_id AND user_id=NEW.user_id AND approval_ref=NEW.approval_ref AND expires_at=NEW.authorization_expires_at
          AND expires_at>stamped AND withdrawn_at IS NULL AND capacity_month=date_trunc('month',stamped AT TIME ZONE 'America/New_York')::date;
        IF NOT FOUND OR NEW.payload#>>'{schedule,enabled}' IS DISTINCT FROM 'true' OR NOT EXISTS(SELECT FROM ${p}.recurring_execution WHERE approval_ref=grant_row.approval_ref AND deadline>stamped AND week_start=date_trunc('week',stamped AT TIME ZONE 'America/New_York')::date)
          OR NOT EXISTS(SELECT FROM public.atlas_organization_memberships m JOIN public.atlas_organizations o ON o.id=m.organization_id AND o.status='active' JOIN public.atlas_users u ON u.id=m.user_id AND u.provider='netlify-identity' AND u.id='netlify-identity:'||u.provider_subject WHERE m.organization_id=NEW.organization_id AND m.user_id=NEW.user_id AND m.role='owner' AND m.status='active' AND m.revoked_at IS NULL) THEN RETURN NEW; END IF;
        SELECT * INTO baseline_row FROM ${p}.discovery_notification_baseline WHERE job_id=NEW.id AND organization_id=NEW.organization_id AND user_id=NEW.user_id AND enabled AND approval_ref=NEW.approval_ref AND authorization_expires_at=NEW.authorization_expires_at FOR UPDATE;
        IF NOT FOUND OR baseline_row.baseline_run_id=NEW.run_id THEN RETURN NEW; END IF;
        snapshot:=${p}.notification_candidates(NEW.payload->'cycle',grant_row.manifest);
        IF snapshot IS NULL OR octet_length(snapshot::text)>2097152 THEN RETURN NEW; END IF;
        SELECT p.preferences#>'{categories,strategy research}' INTO preferences FROM public.atlas_notification_preferences p WHERE p.user_id=NEW.user_id;
        IF baseline_row.baseline IS NOT NULL AND COALESCE(preferences->>'enabled','true')<>'false' AND COALESCE(preferences#>>'{channels,inApp}','true')<>'false' THEN
          FOR symbol,candidate IN SELECT key,value FROM jsonb_each(snapshot) LOOP
            cik:=issuer_map->>symbol; prior:=baseline_row.baseline->symbol;
            IF cik IS NULL OR prior IS NULL THEN CONTINUE; END IF;
            events:=${p}.notification_changes(prior,candidate,baseline_row.baseline_at,stamped,cik)||${p}.notification_thesis_review(candidate,prior,NEW.organization_id,NEW.user_id,stamped,cik);
            IF jsonb_array_length(events)=0 THEN CONTINUE; END IF;
            severity:=CASE WHEN EXISTS(SELECT FROM jsonb_array_elements(events) e WHERE e->>'kind'='THESIS_REVIEW_REQUIRED') THEN 'high' ELSE 'caution' END;
            IF COALESCE(preferences->>'severityThreshold','medium')='critical' OR (preferences->>'severityThreshold'='high' AND severity<>'high') THEN CONTINUE; END IF;
            notice_id:='${DISCOVERY_NOTIFICATION_PREFIX}'||encode(sha256(convert_to(jsonb_build_array(NEW.organization_id,NEW.user_id,symbol,events)::text,'UTF8')),'hex');
            INSERT INTO public.atlas_in_app_notifications(id,organization_id,team_workspace_id,user_id,category,severity,status,payload,created_at,updated_at)
            VALUES(notice_id,NEW.organization_id,NULL,NEW.user_id,'strategy research',severity,'unread',jsonb_build_object(
              'id',notice_id,'tenantScope',jsonb_build_object('organizationId',NEW.organization_id,'teamWorkspaceId',NULL,'userId',NEW.user_id,'role','owner'),
              'userId',NEW.user_id,'category','strategy research','severity',severity,'status','unread','title',symbol||' investment research review',
              'message',jsonb_array_length(events)||' material research change(s). Review the cited filings, risks and assumptions before considering any investment action.',
              'sourceEventReference',jsonb_build_object('eventType','completed-discovery-research-change','id',NEW.run_id),'createdAt',stamped,'updatedAt',stamped,
              'visible',true,'deferredByQuietHours',false,'externalDelivery',false,'sensitiveMaterialExcluded',true,'paperTrading',true,'liveOrders',false,'brokerExecution',false,
              'researchChange',jsonb_build_object('symbol',symbol,'issuer',left(candidate->>'issuer',120),'route','/research/'||symbol||'?view=financial-screen','events',events)),stamped,stamped)
            ON CONFLICT(id) DO NOTHING;
            IF FOUND THEN delivered:=delivered+1; END IF;
          END LOOP;
        END IF;
        UPDATE ${p}.discovery_notification_baseline SET baseline=snapshot,baseline_run_id=NEW.run_id,baseline_at=stamped,last_completed_at=stamped,last_delivered=delivered WHERE job_id=NEW.id;
        RETURN NEW;
      END $fn$`,
    `REVOKE ALL ON FUNCTION ${p}.notify_completed_discovery() FROM PUBLIC,atlas_discovery_pilot,atlas_discovery_recurring`,
    `CREATE TRIGGER atlas_discovery_completion_notifications AFTER UPDATE OF status ON public.atlas_investment_discovery_runs
      FOR EACH ROW WHEN (NEW.status='completed' AND OLD.status IS DISTINCT FROM 'completed') EXECUTE FUNCTION ${p}.notify_completed_discovery()`,
  ]),
})
