-- Prior histories may already have been pruned. Only new agents can qualify.
ALTER TABLE "RunnerAgent" ADD COLUMN "desktopState" varchar(16) DEFAULT 'ineligible' NOT NULL;--> statement-breakpoint
ALTER TABLE "RunnerAgent" ALTER COLUMN "desktopState" SET DEFAULT 'fresh';--> statement-breakpoint
ALTER TABLE "RunnerAgent" ADD CONSTRAINT "RunnerAgent_desktopState_valid" CHECK ("RunnerAgent"."desktopState" in ('fresh', 'ineligible', 'reserved'));--> statement-breakpoint
CREATE FUNCTION "RunnerAgent_guard_desktop"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."desktopState" = 'reserved' THEN
      RAISE EXCEPTION 'Desktop reservation requires a prewarmed agent';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."desktopState" = 'reserved' THEN
    -- Decommissioning can proceed. No reset, transfer or return to execution.
    IF NEW."desktopState" <> 'reserved' OR NEW."sandboxTrust" <> 'unrestricted'
      OR NEW."sandboxLifecycle" NOT IN ('ready', 'decommissioning', 'decommission_failed')
      OR (NEW.id, NEW.tenant, NEW."sandboxGeneration", NEW."daytonaSandboxId",
          NEW."pinnedSandboxId", NEW."pinnedSandboxGeneration")
        IS DISTINCT FROM (OLD.id, OLD.tenant, OLD."sandboxGeneration", OLD."daytonaSandboxId",
          OLD."pinnedSandboxId", OLD."pinnedSandboxGeneration") THEN
      RAISE EXCEPTION 'Reserved desktop cannot return to execution';
    END IF;
  ELSIF NEW."desktopState" = 'reserved' THEN
    IF OLD."desktopState" <> 'fresh' OR OLD."sandboxTrust" <> 'clean'
      OR OLD."sandboxLifecycle" <> 'ready' OR OLD."warmStatus" <> 'ready'
      OR OLD."warmAttemptVersion" < 1 OR OLD."sandboxGeneration" <> 1
      OR OLD."daytonaSandboxId" IS NULL OR OLD."pinnedSandboxId" IS DISTINCT FROM OLD."daytonaSandboxId"
      OR OLD."pinnedSandboxGeneration" IS DISTINCT FROM OLD."sandboxGeneration"
      OR OLD.status <> 'idle' OR OLD."lastRunAt" IS NOT NULL
      OR (to_jsonb(NEW) - 'desktopState') IS DISTINCT FROM (to_jsonb(OLD) - 'desktopState')
      OR EXISTS (SELECT 1 FROM "RunnerRun" WHERE "agentId" = OLD.id)
      OR EXISTS (SELECT 1 FROM "RunnerOwnerCredential" WHERE "agentId" = OLD.id) THEN
      RAISE EXCEPTION 'Desktop reservation requires a fresh dedicated machine';
    END IF;
    -- Interactive input is unrestricted. Never label an exposed machine clean.
    NEW."sandboxTrust" := 'unrestricted';
    NEW.version := OLD.version + 1;
    NEW."updatedAt" := clock_timestamp();
  ELSIF OLD."desktopState" = 'ineligible' AND NEW."desktopState" <> 'ineligible' THEN
    RAISE EXCEPTION 'Agent history cannot be cleared';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "RunnerAgent_desktop_guard" BEFORE INSERT OR UPDATE ON "RunnerAgent"
  FOR EACH ROW EXECUTE FUNCTION "RunnerAgent_guard_desktop"();--> statement-breakpoint
CREATE FUNCTION "RunnerAgent_exclude_desktop_work"() RETURNS trigger AS $$
DECLARE
  assignment varchar(16);
BEGIN
  IF TG_TABLE_NAME = 'RunnerRun' THEN
    SELECT "desktopState" INTO assignment FROM "RunnerAgent"
      WHERE id = NEW."agentId" AND tenant = NEW.tenant FOR UPDATE;
    IF assignment = 'fresh' THEN
      -- Retention and cancellation must never make a used agent fresh.
      UPDATE "RunnerAgent" SET "desktopState" = 'ineligible'
        WHERE id = NEW."agentId" AND tenant = NEW.tenant;
    END IF;
  ELSE
    SELECT "desktopState" INTO assignment FROM "RunnerAgent"
      WHERE id = NEW."agentId" AND tenant = NEW.tenant FOR SHARE;
  END IF;
  IF assignment = 'reserved' THEN
    RAISE EXCEPTION 'Desktop agent is reserved';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "RunnerRun_desktop_guard" BEFORE INSERT OR UPDATE OF "agentId", tenant ON "RunnerRun"
  FOR EACH ROW EXECUTE FUNCTION "RunnerAgent_exclude_desktop_work"();--> statement-breakpoint
CREATE TRIGGER "RunnerOwnerCredential_desktop_guard" BEFORE INSERT OR UPDATE OF "agentId", tenant ON "RunnerOwnerCredential"
  FOR EACH ROW EXECUTE FUNCTION "RunnerAgent_exclude_desktop_work"();
