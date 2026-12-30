import { BugIcon, PlayCircleIcon, UsersIcon } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";

import { projectAtom } from "@/client/api/projects";
import { dataOf, isUnsettled, useResult } from "@/client/api/use-result";
import { RecordingSwitch } from "@/client/components/CaptureSettings";
import {
  btnClass,
  PageFrame,
  PageHead,
  Panel,
  SectionMessage,
} from "@/client/components/optic";

const PAGES = {
  People: { icon: UsersIcon, shows: "People who use your app show up here." },
  Recordings: {
    icon: PlayCircleIcon,
    shows: "Recordings of people using your app show up here.",
  },
  Errors: { icon: BugIcon, shows: "Errors your app throws show up here." },
};

export const useNeedsSetup = (projectId: number): boolean | undefined => {
  const project = useResult(projectAtom(projectId));
  return isUnsettled(project)
    ? undefined
    : dataOf(project)?.ingested_event === false;
};

export const FinishSetup = ({
  projectId,
  page,
}: {
  readonly projectId: number;
  readonly page: keyof typeof PAGES;
}) => (
  <PageFrame head={<PageHead title={page} />}>
    <Panel>
      <SectionMessage
        icon={PAGES[page].icon}
        title={PAGES[page].shows}
        size="page"
        actions={
          <Link
            to="/project/$projectId"
            params={{ projectId }}
            className={btnClass("secondary", "sm")}
          >
            Finish setup
          </Link>
        }
      />
      {page === "Recordings" ? <RecordingSwitch projectId={projectId} /> : null}
    </Panel>
  </PageFrame>
);
