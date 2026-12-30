import { Collapsible } from "@base-ui/react/collapsible";
import { CaretRightIcon } from "@phosphor-icons/react";
import { useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { useGatewayUrl } from "@/client/components/AllAppsLink";
import { Btn, CopyButton, PanelHead } from "@/client/components/optic";
import { withKeys } from "@/client/lib/react-keys";

const COLORS = {
  plain: undefined,
  keyword: "text-(--o-accent-text)",
  string: "text-(--o-good)",
  name: "text-(--o-warn)",
} as const;

type Piece = readonly [color: keyof typeof COLORS, text: string];

const FRAMEWORK_GUIDES = "https://posthog.com/docs/frameworks";

const INSTALL_COMMAND: readonly Piece[] = [["plain", "npm install posthog-js"]];

const MIGRATION_GUIDE =
  "https://github.com/every-app/openhawk/blob/main/docs/how-to-incrementally-migrate.md";

const FORWARD_COMMAND: readonly Piece[] = [
  ["plain", "everyapp secret set FORWARD_TO --app openhawk"],
];

const POSTHOG_HOST = "https://us.i.posthog.com";

const beforeHost = (token: string): readonly Piece[] => [
  ["keyword", "import"],
  ["plain", " posthog "],
  ["keyword", "from"],
  ["plain", " "],
  ["string", '"posthog-js"'],
  ["plain", ";\n\nposthog.init("],
  ["string", `"${token}"`],
  ["plain", ", {"],
];

const hostLine = (host: string): readonly Piece[] => [
  ["name", "api_host"],
  ["plain", ": "],
  ["string", `"${host}"`],
  ["plain", ","],
];

const AFTER_HOST: readonly Piece[] = [
  ["plain", "  "],
  ["name", "defaults"],
  ["plain", ": "],
  ["string", '"2025-11-30"'],
  ["plain", ",\n});"],
];

const initSnippet = (token: string, origin: string): readonly Piece[] => [
  ...beforeHost(token),
  ["plain", "\n  "],
  ...hostLine(origin),
  ["plain", "\n"],
  ...AFTER_HOST,
];

const textOf = (pieces: readonly Piece[]) =>
  pieces.map(([, text]) => text).join("");

const Colored = ({ pieces }: { readonly pieces: readonly Piece[] }) =>
  withKeys(pieces, ([, text]) => text).map(({ key, item: [color, text] }) => (
    <span key={key} className={COLORS[color]}>
      {text}
    </span>
  ));

const Code = ({
  pieces,
  copyLabel,
  successMessage,
  scrollLabel,
}: {
  readonly pieces: readonly Piece[];
  readonly copyLabel: string;
  readonly successMessage: string;
  readonly scrollLabel?: string;
}) => (
  <div className="oh-code">
    <pre
      {...(scrollLabel === undefined
        ? {}
        : { role: "region", "aria-label": scrollLabel, tabIndex: 0 })}
    >
      <Colored pieces={pieces} />
    </pre>
    <CopyButton
      value={textOf(pieces)}
      label={copyLabel}
      iconOnly
      successMessage={successMessage}
    />
  </div>
);

const HostChange = ({ token }: { readonly token: string }) => {
  const { origin } = useRouter();
  const added = hostLine(origin);
  return (
    <div className="oh-code relative px-0!">
      <pre
        className="flex-1 px-0! *:block *:w-max *:min-w-full"
        role="region"
        aria-label="Line to change"
        tabIndex={0}
      >
        <span className="*:block *:px-4">
          <span>
            <Colored pieces={beforeHost(token)} />
          </span>
          <span className="bg-(--o-slab) bg-[linear-gradient(var(--o-bad-tint),var(--o-bad-tint))]">
            <span className="text-(--o-bad)">- </span>
            <Colored pieces={hostLine(POSTHOG_HOST)} />
          </span>
          <span className="bg-(--o-slab) bg-[linear-gradient(var(--o-good-tint),var(--o-good-tint))]">
            <span className="text-(--o-good)">+ </span>
            <Colored pieces={added} />
          </span>
          <span>
            <Colored pieces={AFTER_HOST} />
          </span>
        </span>
      </pre>
      <CopyButton
        className="absolute! top-2 right-2"
        value={textOf(added)}
        label="Copy new line"
        iconOnly
        successMessage="Copied the new line."
      />
    </div>
  );
};

export const ProjectToken = ({
  token,
  onReplace,
}: {
  readonly token: string;
  readonly onReplace: () => void;
}) => (
  <section className="oh-code-section">
    <PanelHead
      title="Project token"
      actions={
        <Btn size="sm" onClick={onReplace}>
          Use existing token…
        </Btn>
      }
    />
    <Code
      pieces={[["plain", token]]}
      copyLabel="Copy token"
      successMessage="Copied the token."
    />
  </section>
);

export const Step = ({
  title,
  text,
  children,
}: {
  readonly title: string;
  readonly text?: ReactNode;
  readonly children: ReactNode;
}) => (
  <li className="py-5 text-(length:--o-t-sm) leading-5">
    <h3 className="m-0 font-semibold">{title}</h3>
    {text === undefined ? null : (
      <p className="oh-step-text mt-1! mb-0! text-(--o-ink-2)">{text}</p>
    )}
    <div className="mt-3">{children}</div>
  </li>
);

const OptionalSetup = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) => (
  <Collapsible.Root className="mb-4 rounded-(--o-r-ctl) border border-dashed border-(--o-line-2)">
    <Collapsible.Trigger className="group flex w-full cursor-pointer items-center gap-2 rounded-(--o-r-ctl) px-3 py-2.5 text-left hover:bg-(--o-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--o-focus)">
      <CaretRightIcon
        className="size-3.5 shrink-0 text-(--o-ink-3) transition-transform group-data-panel-open:rotate-90 motion-reduce:transition-none"
        aria-hidden
      />
      <span className="min-w-0 flex-1 font-medium">
        {title} <span className="font-normal text-(--o-ink-3)">(optional)</span>
      </span>
      <span className="shrink-0 text-xs font-medium text-(--o-accent-text) group-data-panel-open:invisible">
        Set up
      </span>
    </Collapsible.Trigger>
    <Collapsible.Panel className="px-3 pb-3">{children}</Collapsible.Panel>
  </Collapsible.Root>
);

export const ChangeHostStep = ({ token }: { readonly token: string }) => {
  const byEveryApp = useGatewayUrl() !== null;
  return (
    <Step title="2. Update it on your website">
      <OptionalSetup title="Keep sending events to PostHog too">
        <p className="mt-0! mb-3! text-(--o-ink-2)">
          OpenHawk forwards your events and recordings to PostHog and keeps its
          own copy of the events, so you can try OpenHawk before you switch.
          This covers every project on your install.
        </p>
        {byEveryApp ? (
          <>
            <p className="oh-step-text mt-0! mb-3! text-(--o-ink-2)">
              Run this, then enter your PostHog host, such as{" "}
              <code className="select-all">{POSTHOG_HOST}</code>.
            </p>
            <Code
              pieces={FORWARD_COMMAND}
              copyLabel="Copy command"
              successMessage="Copied the command."
              scrollLabel="Forwarding command"
            />
          </>
        ) : (
          <a
            className="oh-link"
            href={`${MIGRATION_GUIDE}#2-forward-to-posthog`}
            target="_blank"
            rel="noreferrer"
          >
            Turn on forwarding
          </a>
        )}
      </OptionalSetup>
      <p className="oh-step-text mt-0! mb-3! text-(--o-ink-2)">
        Some PostHog features and privacy settings don&apos;t carry over.{" "}
        <a
          className="oh-link"
          href={`${MIGRATION_GUIDE}#things-to-know`}
          target="_blank"
          rel="noreferrer"
        >
          Read the guide first
        </a>
      </p>
      <p className="oh-step-text mt-0! mb-3! text-(--o-ink-2)">
        Search your code for <code>api_host</code>, then change this line to
        send events to OpenHawk instead of PostHog.
      </p>
      <HostChange token={token} />
    </Step>
  );
};

export const InstallSteps = ({
  token,
  children,
}: {
  readonly token: string;
  readonly children?: ReactNode;
}) => {
  const { origin } = useRouter();
  return (
    <ol className="m-0 list-none p-0">
      <Step title="1. Install the package">
        <Code
          pieces={INSTALL_COMMAND}
          copyLabel="Copy command"
          successMessage="Copied the command."
        />
      </Step>
      <Step
        title="2. Add it to your website"
        text={
          <>
            Paste this where your website starts.{" "}
            <a
              className="oh-link"
              href={FRAMEWORK_GUIDES}
              target="_blank"
              rel="noreferrer"
            >
              Find the right file for your framework
            </a>
          </>
        }
      >
        <Code
          pieces={initSnippet(token, origin)}
          copyLabel="Copy snippet"
          successMessage="Copied the snippet."
          scrollLabel="JavaScript snippet"
        />
      </Step>
      {children}
    </ol>
  );
};

export const InstallCode = ({ token }: { readonly token: string }) => (
  <section className="oh-code-section">
    <PanelHead title="Install code" />
    <InstallSteps token={token} />
  </section>
);
