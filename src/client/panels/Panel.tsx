import type { Icon } from "@phosphor-icons/react";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ChartBarIcon,
  DotsThreeIcon,
  TrashIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import { Link, linkOptions } from "@tanstack/react-router";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { PanelQuery, Tile } from "@/client/api/dashboards";
import { titleOf } from "@/client/api/dashboards";
import { projectAtom } from "@/client/api/projects";
import { isSqlBusy } from "@/client/api/sql";
import type { Query } from "@/client/api/use-result";
import { dataOf, failureOf, useResult } from "@/client/api/use-result";
import { btnClass, ConfirmAction, Notice } from "@/client/components/optic";
import { LoadingRows, QueryError } from "@/client/components/QueryState";
import { SqlBusy } from "@/client/components/SqlBusy";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/client/components/ui/dropdown-menu";
import { dayIn } from "@/client/lib/dates";
import { DEFAULT_ISSUE_RANGE } from "@/client/lib/event-range";

import type { Range } from "../../shared/dashboard-ranges.ts";
import { ChartGhost } from "./ChartGhost.tsx";
import { tileQuery } from "./dashboard-range.ts";
import type { Drill } from "./drill.ts";
import { drillOf } from "./drill.ts";
import { isLine, isMetric, PanelChart } from "./PanelChart.tsx";
import type { PanelState } from "./run-panel.ts";
import { panelAtom } from "./run-panel.ts";
import { bucketIn, everyDay, titleIn } from "./templates.ts";
import type { Direction } from "./tile-moves.ts";
import { movesFrom } from "./tile-moves.ts";
import { TileMessage } from "./TileMessage.tsx";

const decodeKind = Schema.decodeUnknownOption(
  Schema.Struct({
    kind: Schema.String,
    display: Schema.optionalKey(Schema.String),
    source: Schema.optionalKey(
      Schema.Struct({ kind: Schema.optionalKey(Schema.String) }),
    ),
  }),
);

const unsupported = (query: unknown): string => {
  const message = "OpenHawk doesn't support this type of chart";
  const name = Option.map(
    decodeKind(query),
    ({ kind, display, source }) => display ?? source?.kind ?? kind,
  );
  return Option.match(name, {
    onNone: () => `${message}.`,
    onSome: (type) => `${message} (${type}). It's saved unchanged.`,
  });
};

const MOVES: Readonly<
  Record<Direction, { readonly label: string; readonly Icon: Icon }>
> = {
  left: { label: "Move left", Icon: ArrowLeftIcon },
  right: { label: "Move right", Icon: ArrowRightIcon },
  up: { label: "Move up", Icon: ArrowUpIcon },
  down: { label: "Move down", Icon: ArrowDownIcon },
};

const columnsAround = (element: HTMLElement | null): number => {
  const grid = element?.closest(".oh-tiles");
  return grid instanceof HTMLElement
    ? getComputedStyle(grid).gridTemplateColumns.split(" ").length
    : 1;
};

const TileMenu = ({
  title,
  at,
  count,
  onMove,
  onRemove,
}: {
  readonly title: string;
  readonly at: number;
  readonly count: number;
  readonly onMove: (to: number) => void;
  readonly onRemove: () => void;
}) => {
  const trigger = useRef<HTMLButtonElement>(null);
  const [asking, setAsking] = useState(false);
  const [columns, setColumns] = useState(1);
  return (
    <>
      <DropdownMenu
        onOpenChange={() => {
          setColumns(columnsAround(trigger.current));
        }}
      >
        <DropdownMenuTrigger
          ref={trigger}
          className={`${btnClass("quiet", "sm")} o-icon-btn`}
          aria-label={`Options for ${title}`}
          title="Chart options"
        >
          <DotsThreeIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {movesFrom(at, count, columns).map(({ direction, to }) => {
            const { label, Icon } = MOVES[direction];
            return (
              <DropdownMenuItem
                key={direction}
                onClick={() => {
                  onMove(to);
                }}
              >
                <Icon aria-hidden />
                {label}
              </DropdownMenuItem>
            );
          })}
          {count > 1 ? <DropdownMenuSeparator /> : null}
          <DropdownMenuItem
            className="text-(--o-bad)! [&_svg]:text-(--o-bad)!"
            onClick={() => {
              setAsking(true);
            }}
          >
            <TrashIcon aria-hidden />
            Remove chart
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {asking ? (
        <ConfirmAction
          title="Remove this chart?"
          confirmLabel="Remove"
          onConfirm={onRemove}
          onClose={() => {
            setAsking(false);
          }}
          finalFocus={() =>
            trigger.current ?? document.getElementById("content")
          }
        >
          No events are deleted.
        </ConfirmAction>
      ) : null}
    </>
  );
};

const PanelFailure = ({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}) =>
  isSqlBusy(error) ? (
    <SqlBusy what="This chart" onRetry={onRetry} />
  ) : (
    <QueryError error={error} onRetry={onRetry} />
  );

type Shown = {
  readonly query: PanelQuery;
  readonly result: AsyncResult.Success<PanelState, unknown>;
};

const useShown = (
  query: PanelQuery,
  result: Query<PanelState>["result"],
): Shown | null => {
  const [last, setLast] = useState<Shown | null>(null);
  if (AsyncResult.isSuccess(result)) {
    if (last?.result !== result) {
      setLast({ query, result });
    }
    return { query, result };
  }
  return last;
};

const PanelBody = ({
  projectId,
  query,
  shown,
  result,
}: {
  readonly projectId: number;
  readonly query: PanelQuery;
  readonly shown: Shown | null;
  readonly result: Query<PanelState>["result"];
}) => {
  const project = dataOf(useResult(projectAtom(projectId)));
  if (shown === null) {
    return isLine(query) ? <ChartGhost /> : <LoadingRows />;
  }
  const stale = shown.result !== result || result.waiting;
  const state = shown.result.value;
  const inUtc =
    shown.query.kind === "InsightVizNode" &&
    shown.query.source.modifiers?.convertToProjectTimezone === false;
  const timezone = inUtc ? "UTC" : project?.timezone;
  const localDay = (at: number) =>
    timezone === undefined ? undefined : dayIn(timezone, at);
  const today = localDay(shown.result.timestamp);
  const inDays = bucketIn(shown.query) === "day";
  return (
    <div className="oh-tile-content" aria-busy={stale}>
      <PanelChart
        key={shown.result.timestamp}
        query={shown.query}
        rows={
          today === undefined
            ? state.rows
            : everyDay(shown.query, state.rows, today)
        }
        today={inDays ? today : state.latest}
        timezone={inDays ? undefined : timezone}
        createdDay={
          project === undefined
            ? undefined
            : localDay(Date.parse(project.created_at))
        }
      />
      {state.truncated ? (
        <Notice role="status">
          Query result limit reached. Some rows may be missing.
        </Notice>
      ) : null}
    </div>
  );
};

const drillOptions = (drill: Drill, projectId: number) => {
  if (drill.to === "/project/$projectId/errors") {
    return linkOptions({
      to: drill.to,
      params: { projectId },
      search: {
        status: drill.status === "active" ? undefined : drill.status,
        range: drill.range === DEFAULT_ISSUE_RANGE ? undefined : drill.range,
      },
    });
  }
  if (drill.to === "/project/$projectId/recordings") {
    return linkOptions({ to: drill.to, params: { projectId } });
  }
  return linkOptions({
    to: drill.to,
    params: { projectId },
    search: { q: drill.q },
  });
};

class PanelBoundary extends Component<
  { readonly children: ReactNode },
  { readonly failed: boolean }
> {
  public override state = { failed: false };

  public static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  public override render(): ReactNode {
    return this.state.failed ? (
      <TileMessage
        icon={WarningCircleIcon}
        tone="bad"
        title="This chart can't be shown"
      >
        Remove it and add it again.
      </TileMessage>
    ) : (
      this.props.children
    );
  }
}

const TileBody = ({
  projectId,
  query,
  options,
}: {
  readonly projectId: number;
  readonly query: PanelQuery;
  readonly options: ReturnType<typeof drillOptions> | null;
}) => {
  const { result, retry } = useResult(panelAtom({ projectId, query }));
  const shown = useShown(query, result);
  const failure = failureOf(result);
  const body = `oh-tile-body ${isMetric(query) ? "h-32" : "h-62"}`;
  const content = Option.isSome(failure) ? (
    <PanelFailure error={failure.value} onRetry={retry} />
  ) : (
    <PanelBoundary key={JSON.stringify(shown?.query ?? query)}>
      <PanelBody
        projectId={projectId}
        query={query}
        shown={shown}
        result={result}
      />
    </PanelBoundary>
  );
  return options === null || Option.isSome(failure) ? (
    <div className={body} data-testid="panel-body">
      {content}
    </div>
  ) : (
    <Link
      {...options}
      className={body}
      data-drill=""
      data-testid="panel-body"
      tabIndex={-1}
    >
      <span className="sr-only">View data</span>
      {content}
    </Link>
  );
};

export const Panel = ({
  projectId,
  range,
  tile,
  at,
  count,
  onMove,
  onRemove,
}: {
  readonly projectId: number;
  readonly range: Range;
  readonly tile: Tile;
  readonly at: number;
  readonly count: number;
  readonly onMove: (to: number) => void;
  readonly onRemove: () => void;
}) => {
  const { shown: parsed } = tileQuery(tile, range);
  const title =
    parsed === undefined ? titleOf(tile) : titleIn(titleOf(tile), parsed);
  const drill = parsed === undefined ? undefined : drillOf(parsed);
  const options = drill === undefined ? null : drillOptions(drill, projectId);
  return (
    <article className="oh-tile" aria-label={title} data-testid="panel">
      <header className="oh-tile-head">
        <h2 className="o-panel-title" title={title}>
          {options === null ? (
            title
          ) : (
            <Link {...options} className="oh-tile-link">
              {title}
            </Link>
          )}
        </h2>
        <TileMenu
          title={title}
          at={at}
          count={count}
          onMove={onMove}
          onRemove={onRemove}
        />
      </header>
      {parsed === undefined ? (
        <div className="oh-tile-body h-62" data-testid="panel-body">
          <TileMessage icon={ChartBarIcon} title="Unsupported chart">
            {unsupported(tile.insight.query)}
          </TileMessage>
        </div>
      ) : (
        <TileBody projectId={projectId} query={parsed} options={options} />
      )}
    </article>
  );
};
