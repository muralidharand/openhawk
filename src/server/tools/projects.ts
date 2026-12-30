import { Effect, Schema } from "effect";

import { ANALYTICS_CONFIGS } from "../api/project-configs.ts";
import { ProjectFields as Settings } from "../api/project-schemas.ts";
import { projectDetail } from "../api/project-view.ts";
import {
  createProject,
  everyProject,
  updateProjectSettings,
} from "../api/projects.ts";
import { only, without, withoutNulls } from "./response.ts";
import type { ToolBuilder } from "./run.ts";
import { openProjectRow, origin, Refused } from "./run.ts";

const SECRETS = [
  "live_events_token",
  "heatmaps_screenshot_secret",
  "default_modifiers",
];

const HIDDEN_WHEN_READ = [
  ...SECRETS,
  "available_setup_task_ids",
  "onboarding_tasks",
  "live_events_columns",
  "product_intents.*.created_at",
  "product_intents.*.updated_at",
];

const {
  recording_domains: _domains,
  api_token: _token,
  ...settable
} = Settings.fields;

const marketing = ANALYTICS_CONFIGS.marketing_analytics_config.schema;
const updatable = {
  ...settable,
  api_token: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Replaces the project token, for example with the PostHog project token an app already sends. Needs confirm_api_token_change. Only organization admins can change it.",
    }),
  ),
  timezone: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The project's IANA time zone name, such as UTC or Europe/London.",
    }),
  ),
  marketing_analytics_config: Schema.optionalKey(
    marketing.mapFields((fields) => ({
      ...fields,
      conversion_goals: Schema.optionalKey(
        Schema.Array(Schema.Record(Schema.String, Schema.Unknown)).annotate({
          description:
            "Conversion goals as PostHog's EventsNode, ActionsNode or DataWarehouseNode queries, each with conversion_goal_id and conversion_goal_name.",
        }),
      ),
    })),
  ),
};

const TOKEN_WARNING =
  "Changing api_token stops recording from every app that still sends the current token. Tell the user this and ask them to confirm. If they do, call again with confirm_api_token_change set to true. If the app should keep sending to PostHog too, forwarding (FORWARD_TO) has to be on before api_host is changed: https://github.com/every-app/openhawk/blob/main/docs/how-to-incrementally-migrate.md";

const idOf = (description: string) =>
  Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThan(0)).annotate({ description }),
  );

export const projectTools = (tool: ToolBuilder) => ({
  projects_get: tool.org({
    title: "Get projects",
    description:
      "Fetches projects that the user has access to in the current organization.",
    risk: "read",
    input: {},
    run: (_args, { caller }) =>
      Effect.map(everyProject(caller), (projects) =>
        projects.map((project) => without(project, ["api_token"])),
      ),
  }),
  project_get: tool.org({
    title: "Get project",
    description:
      "Retrieve a project and its settings. Omit the ID when there is only one project. This is the one tool that returns the project API token, also called the project API key, so ask for a single project when you need it. When you install or configure a PostHog SDK, use `api_token` as the project token and `api_host` as the SDK's `api_host`. The token is public, so it can ship in client-side bundles, but treat it as configuration: read both from the app's environment and never hard-code them in source files.",
    risk: "read",
    input: {
      id: idOf(
        "Project ID, from projects_get. Can be omitted when there is only one project.",
      ),
    },
    run: ({ id }, { caller, context }) =>
      Effect.gen(function* readProject() {
        const row = yield* openProjectRow(caller, id, "id");
        const project = yield* projectDetail(row, caller, origin(context));
        return withoutNulls(without(project, HIDDEN_WHEN_READ));
      }),
  }),
  project_create: tool.org({
    title: "Create project",
    description:
      "Create a project in the organization. A project is a separate data container with its own API token, so use it to keep unrelated data apart, for example staging and production. Only organization admins can create projects. Confirm with the user before creating one.",
    risk: "write",
    input: { name: Settings.fields.name },
    run: (args, { caller, context }) =>
      Effect.map(createProject(caller, args, origin(context)), (created) =>
        only(created, [
          "id",
          "name",
          "organization",
          "api_token",
          "created_at",
        ]),
      ),
  }),
  project_settings_update: tool.org({
    title: "Update project settings",
    description:
      "Update a project's settings using PATCH semantics: only the fields included are changed. Use `project_get` first to inspect current settings. Always confirm changes with the user before applying.",
    risk: "write",
    destructive: true,
    idempotent: true,
    input: {
      ...updatable,
      confirm_api_token_change: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "Set to true only after the user confirms replacing the project token. Apps that still send the old token stop being recorded.",
        }),
      ),
      id: idOf(
        "ID of the project to update, from projects_get. Can be omitted when there is only one project.",
      ),
    },
    run: (
      { id, confirm_api_token_change: confirmed, ...body },
      { caller, context },
    ) =>
      Effect.gen(function* updateProject() {
        const row = yield* openProjectRow(caller, id, "id");
        if (
          body.api_token !== undefined &&
          body.api_token !== row.token &&
          confirmed !== true
        ) {
          return yield* new Refused({ message: TOKEN_WARNING });
        }
        return without(
          yield* updateProjectSettings(caller, row, body, origin(context)),
          ["api_token", ...SECRETS],
        );
      }),
  }),
});
