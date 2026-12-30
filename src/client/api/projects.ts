import { Effect } from "effect";
import { Atom } from "effect/reactivity";

import { fromBrowserStorage } from "@/client/lib/browser-storage";
import { rememberSavedToken } from "@/client/lib/saved-token";
import { ProjectDetail } from "@/server/api/project-schemas";

import { action, api, query, queryFamily } from "./atoms.ts";

const projectKeys = {
  all: "projects",
  one: (projectId: number) => `projects:${projectId}`,
};

const ofProject = (projectId: number) => ({ project_id: String(projectId) });

export const projectAtom = queryFamily(
  (projectId: number) =>
    api((client) =>
      client.projectAdmin.getProject({ params: ofProject(projectId) }),
    ),
  (projectId) => ({
    keys: [projectKeys.all, projectKeys.one(projectId)],
    refetchOnFocus: true,
    serial: { key: `project:${projectId}`, schema: ProjectDetail },
  }),
);

export const processingAtom = queryFamily(
  (projectId: number) =>
    api((client) =>
      client.projects.getProcessing({ params: ofProject(projectId) }),
    ),
  () => ({ keys: [], refetchOnFocus: true }),
);

export const projectsAtom = query(
  api((client) =>
    client.projectAdmin
      .listProjects({ query: { limit: "1000" } })
      .pipe(Effect.map((page) => page.results)),
  ),
  { keys: [projectKeys.all] },
);

export const createProject = action<void, typeof ProjectDetail.Type>(
  () => api((client) => client.projectAdmin.createProject({ payload: {} })),
  () => [projectKeys.all],
);

export const setProjectToken = Atom.family((projectId: number) =>
  action(
    (token: string, get) =>
      api((client) =>
        client.projectAdmin.updateProject({
          params: ofProject(projectId),
          payload: { api_token: token },
        }),
      ).pipe(
        Effect.tap((detail) =>
          Effect.sync(() => {
            fromBrowserStorage(rememberSavedToken(projectId, detail.api_token));
            get.set(projectAtom(projectId), detail);
          }),
        ),
      ),
    () => [projectKeys.all],
  ),
);

export const recordsSessions = (project: typeof ProjectDetail.Type): boolean =>
  project.session_recording_opt_in === true;

export type CaptureSetting =
  | "session_recording_opt_in"
  | "capture_console_log_opt_in"
  | "autocapture_exceptions_opt_in";

export const setCaptureSetting = Atom.family(
  ({
    projectId,
    name,
  }: {
    readonly projectId: number;
    readonly name: CaptureSetting;
  }) =>
    action(
      (on: boolean, get) =>
        api((client) =>
          client.projectAdmin.updateProject({
            params: ofProject(projectId),
            payload: { [name]: on },
          }),
        ).pipe(
          Effect.tap((detail) =>
            Effect.sync(() => {
              get.set(projectAtom(projectId), detail);
            }),
          ),
        ),
      () => [projectKeys.one(projectId)],
    ),
);
