import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { parseToml } from "./core/parse.ts";
import { validateWorkflow } from "./core/validate.ts";
import { WorkflowStore } from "./runner/store.ts";
import { WorkflowExecutor } from "./runner/executor.ts";

const dbPath =
  process.env.WORKFLOW_DB_PATH ||
  resolve(process.env.WORKFLOW_DIR || process.cwd(), "workflows.db");

const args = process.argv.slice(2);
const command = args[0];

function usage() {
  console.log(`
Usage: wf <command> [arguments]

Commands:
  list                           List all workflows in the store
  get <id>                       Output TOML content for a workflow
  validate <file.toml>           Validate a workflow TOML file
  import <file.toml>             Import and save a workflow TOML file
  export <id> [output.toml]      Export workflow TOML to file
  run <id> [json_payload]        Trigger a workflow run
  versions <id>                  Show version history for a workflow
  rollback <id> <version>        Rollback workflow to a specific version
`);
  process.exit(1);
}

if (!command) {
  usage();
}

async function main() {
  const store = new WorkflowStore(dbPath);

  try {
    switch (command) {
      case "list": {
        const workflows = store.listWorkflows();
        if (workflows.length === 0) {
          console.log("No workflows found in database.");
          return;
        }
        console.log("ID\t\tENABLED\tVERSION\tNAME");
        console.log("─".repeat(60));
        for (const wf of workflows) {
          console.log(
            `${wf.id}\t${wf.enabled ? "yes" : "no"}\tv${wf.latest_version}\t${wf.name}`,
          );
        }
        break;
      }

      case "get": {
        const id = args[1];
        if (!id) {
          console.error("Error: Workflow ID required");
          process.exit(1);
        }
        const wf = store.getWorkflow(id);
        if (!wf) {
          console.error(`Error: Workflow "${id}" not found`);
          process.exit(1);
        }
        console.log(wf.toml);
        break;
      }

      case "validate": {
        const file = args[1];
        if (!file) {
          console.error("Error: File path required");
          process.exit(1);
        }
        const content = readFileSync(resolve(process.cwd(), file), "utf8");
        const wf = parseToml(content);
        const res = validateWorkflow(wf);
        if (res.valid) {
          console.log(`✓ Workflow "${wf.id}" (${wf.name}) is valid.`);
        } else {
          console.error(
            `✗ Workflow validation failed with ${res.errors.length} error(s):`,
          );
          for (const err of res.errors) {
            console.error(
              `  - [${err.rule}] ${err.message}${err.path ? ` (path: ${err.path})` : ""}`,
            );
          }
          process.exit(1);
        }
        break;
      }

      case "import": {
        const file = args[1];
        if (!file) {
          console.error("Error: File path required");
          process.exit(1);
        }
        const content = readFileSync(resolve(process.cwd(), file), "utf8");
        const wf = parseToml(content);
        const validation = validateWorkflow(wf);
        if (!validation.valid) {
          console.error(`✗ Cannot import invalid workflow:`);
          for (const err of validation.errors) {
            console.error(`  - [${err.rule}] ${err.message}`);
          }
          process.exit(1);
        }
        const saved = store.saveWorkflow(content, "Imported via CLI", "cli");
        console.log(
          `✓ Imported workflow "${saved.id}" at version ${saved.version}.`,
        );
        break;
      }

      case "export": {
        const id = args[1];
        const outPath = args[2];
        if (!id) {
          console.error("Error: Workflow ID required");
          process.exit(1);
        }
        const wf = store.getWorkflow(id);
        if (!wf) {
          console.error(`Error: Workflow "${id}" not found`);
          process.exit(1);
        }
        if (outPath) {
          writeFileSync(resolve(process.cwd(), outPath), wf.toml, "utf8");
          console.log(`✓ Exported "${id}" to ${outPath}`);
        } else {
          console.log(wf.toml);
        }
        break;
      }

      case "run": {
        const id = args[1];
        const payloadRaw = args[2];
        if (!id) {
          console.error("Error: Workflow ID required");
          process.exit(1);
        }
        let payload = {};
        if (payloadRaw) {
          try {
            payload = JSON.parse(payloadRaw);
          } catch {
            console.error("Error: Payload must be valid JSON");
            process.exit(1);
          }
        }
        const executor = new WorkflowExecutor({ store });
        console.log(`Starting run for workflow "${id}"...`);
        const run = await executor.startRun(id, payload, "cli");
        console.log(`Run status: ${run.status} (ID: ${run.id})`);
        if (run.error) {
          console.error(`Run error: ${run.error}`);
        }
        break;
      }

      case "versions": {
        const id = args[1];
        if (!id) {
          console.error("Error: Workflow ID required");
          process.exit(1);
        }
        const versions = store.getWorkflowVersions(id);
        if (versions.length === 0) {
          console.log(`No versions found for "${id}".`);
          return;
        }
        console.log("VERSION\tCREATED\t\t\tCOMMENT");
        console.log("─".repeat(60));
        for (const v of versions) {
          const dateStr = new Date(v.created_at).toISOString();
          console.log(`v${v.version}\t${dateStr}\t${v.comment || "-"}`);
        }
        break;
      }

      case "rollback": {
        const id = args[1];
        const version = Number(args[2]);
        if (!id || !version) {
          console.error("Error: Workflow ID and version number required");
          process.exit(1);
        }
        const res = store.rollbackWorkflow(
          id,
          version,
          `CLI rollback to v${version}`,
        );
        console.log(
          `✓ Rolled back "${id}" to version ${version}. Created new version ${res.version}.`,
        );
        break;
      }

      default:
        console.error(`Unknown command: ${command}`);
        usage();
    }
  } finally {
    store.close();
  }
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
