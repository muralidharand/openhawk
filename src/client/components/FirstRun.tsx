import { useAtomSet } from "@effect/atom-react";
import { Exit, Function, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";

import { invalidate, pollWhile } from "@/client/api/atoms";
import { dashboardKeys } from "@/client/api/dashboards";
import { FIRST_EVENT_POLL_MS } from "@/client/api/first-run";
import { projectAtom, setProjectToken } from "@/client/api/projects";
import { errorMessage } from "@/client/api/request";
import { dataOf, useAction, useResult } from "@/client/api/use-result";
import {
  ChangeHostStep,
  InstallSteps,
  Step,
} from "@/client/components/InstallSnippet";
import { Btn, Notice, Seg, Waiting } from "@/client/components/optic";
import { Field, FieldError } from "@/client/components/ui/field";
import { Input } from "@/client/components/ui/input";
import { fromBrowserStorage } from "@/client/lib/browser-storage";
import { rememberSavedToken, savedToken } from "@/client/lib/saved-token";
import { isSecretKey, SECRET_KEY_MESSAGE } from "@/server/ingest/token-rule";

type Choice = "no" | "yes";

const QUESTION = "Do you already have a PostHog project token?";

const CHOICES = [
  { value: "no", label: "No, I'm new" },
  { value: "yes", label: "Yes, keep using it" },
] as const;

const CheckStep = ({ children }: { readonly children: ReactNode }) => (
  <Step
    title="3. Check that it works"
    text="Open your website to send the first event."
  >
    {children}
  </Step>
);

const WAITING = <Waiting>Waiting for events…</Waiting>;

const ExistingTokenSteps = ({
  projectId,
  token,
  saved,
  onEdit,
  onSaved,
}: {
  readonly projectId: number;
  readonly token: string;
  readonly saved: boolean;
  readonly onEdit: () => void;
  readonly onSaved: (token: string) => void;
}) => {
  const [draft, setDraft] = useState<string>();
  const save = useAction(setProjectToken(projectId));
  const shown = draft ?? (saved ? token : "");
  const entered = shown.trim();
  const unchanged = saved && entered === token;
  const secret = isSecretKey(entered);
  const keep = (kept: string) => {
    onSaved(kept);
    setDraft(undefined);
  };
  return (
    <ol className="m-0 list-none p-0">
      <Step
        title="1. Paste your PostHog project token"
        text={
          <>
            It starts with <code>phc_</code> and is already in your app.
          </>
        }
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (entered === token) {
              fromBrowserStorage(rememberSavedToken(projectId, token));
              keep(token);
              return;
            }
            void save.run(entered).then((exit) => {
              if (Exit.isSuccess(exit)) {
                keep(exit.value.api_token);
              }
            });
          }}
        >
          <Field>
            <div className="flex items-center gap-2">
              <Input
                aria-label="Project token"
                value={shown}
                placeholder="phc_..."
                autoComplete="off"
                readOnly={save.pending}
                spellCheck={false}
                aria-invalid={save.failed || secret}
                aria-describedby="setup-token-error setup-token-warning"
                onChange={(event) => {
                  onEdit();
                  setDraft(event.target.value);
                  if (save.failed) {
                    save.reset();
                  }
                }}
              />
              <Btn
                type="submit"
                variant="primary"
                pending={save.pending}
                disabled={entered === "" || unchanged || secret}
              >
                {unchanged ? "Saved" : "Save token"}
              </Btn>
            </div>
            {save.failed || secret ? (
              <FieldError id="setup-token-error" className="mt-2!">
                {secret ? SECRET_KEY_MESSAGE : errorMessage(save.error)}
              </FieldError>
            ) : null}
          </Field>
          {entered !== "" && entered !== token && !secret ? (
            <Notice id="setup-token-warning" role="status">
              Apps still sending the current token will stop being recorded.
            </Notice>
          ) : null}
        </form>
      </Step>
      <ChangeHostStep token={saved ? token : "phc_..."} />
      <CheckStep>
        {saved ? (
          WAITING
        ) : (
          <p className="m-0! text-(--o-ink-2)">Save your token first.</p>
        )}
      </CheckStep>
    </ol>
  );
};

const neverChanges = () => Function.constVoid;

const Setup = ({
  projectId,
  token,
}: {
  readonly projectId: number;
  readonly token: string;
}) => {
  const stored = useSyncExternalStore(
    neverChanges,
    () => fromBrowserStorage(savedToken(projectId)),
    Function.constUndefined,
  );
  const [savedNow, setSavedNow] = useState<string>();
  const [chosen, setChosen] = useState<Choice>();
  const saved = token === savedNow || token === stored;
  const choice = chosen ?? (saved ? "yes" : "no");
  return (
    <div className="max-w-2xl">
      <h2 className="mt-0! mb-3! text-base font-semibold">{QUESTION}</h2>
      <Seg
        label={QUESTION}
        value={choice}
        options={CHOICES}
        onChange={setChosen}
      />
      <div className="mt-3">
        {choice === "no" ? (
          <InstallSteps token={token}>
            <CheckStep>{WAITING}</CheckStep>
          </InstallSteps>
        ) : (
          <ExistingTokenSteps
            projectId={projectId}
            token={token}
            saved={saved}
            onEdit={() => {
              setChosen("yes");
            }}
            onSaved={setSavedNow}
          />
        )}
      </div>
    </div>
  );
};

export const FirstEvents = ({ projectId }: { readonly projectId: number }) => {
  const project = dataOf(useResult(projectAtom(projectId)));
  return project?.ingested_event === false ? (
    <Setup key={projectId} projectId={projectId} token={project.api_token} />
  ) : null;
};

export const useIngested = (projectId: number) => {
  const refresh = useAtomSet(invalidate);
  const polled = useMemo(
    () =>
      pollWhile(
        projectAtom(projectId),
        FIRST_EVENT_POLL_MS,
        (result) =>
          !Option.exists(
            AsyncResult.value(result),
            ({ ingested_event: ingested }) => ingested,
          ),
      ),
    [projectId],
  );
  const project = useResult(polled);
  const ingested = dataOf(project)?.ingested_event;
  const { waiting } = project.result;
  const waited = useRef<number>(undefined);
  useEffect(() => {
    if (ingested === false && !waiting) {
      waited.current = projectId;
    } else if (ingested === true && waited.current === projectId) {
      waited.current = undefined;
      toast.success("First event received.");
      refresh([dashboardKeys.one(projectId), dashboardKeys.panels(projectId)]);
    }
  }, [ingested, projectId, refresh, waiting]);
  return ingested === true;
};
