"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { usePathname, useRouter } from "next/navigation";
import * as Dialog from "@radix-ui/react-dialog";
import { GUIDE_PREFERENCE_KEY, type GuidePreference } from "@axon/shared-types";
import { useMyCapabilities } from "../../hooks/useCapabilities";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { mayLeavePage } from "../../hooks/useLeaveGuard";
import { useProjects } from "../../hooks/useProjects";
import { useSetUserPreference, useUserPreference } from "../../hooks/useUserPreference";
import { useIsGuest, useMe, useWorkspaces } from "../../hooks/useWorkspace";
import { pickDefaultWorkspaceSlug } from "../../lib/last-workspace";
import { parseRoute } from "../../lib/route-segments";
import { useGuideStore } from "../../stores/guide.store";
import { useLayoutStore } from "../../stores/layout.store";
import { DialogContent } from "../ui/DialogContent";
import { chaptersFor, type GuideChapter, type GuideStep } from "./chapters";
import { GuideList } from "./GuideList";
import { GuideStepCard } from "./GuideStepCard";
import { placeCard, type Box } from "./place-card";

/** An account may be made with the invitation, which is valid for 14 days, so "new" is a little longer than that. */
const NEW_ACCOUNT_DAYS = 30;
const LOOK_EVERY_MS = 150;

export function isNewAccount(createdAt: string | undefined, now = Date.now()): boolean {
  return createdAt !== undefined && now - Date.parse(createdAt) < NEW_ACCOUNT_DAYS * 86_400_000;
}

/** Is the address `here` (its parts below the workspace) the screen of a step? Any project fits `:project`. */
function isAt(path: string, here: string[]): boolean {
  const parts = path.split("/");
  return parts.length === here.length && parts.every((part, index) => part === ":project" || part === here[index]);
}

/** Where focus goes when the guide closes: the menu entry that opened it is gone by then. */
const helpButton = {
  get current() {
    return document.querySelector<HTMLElement>('[data-guide="help"]');
  },
};

/** The main button of a view has the focus, so that Enter goes on. Not the first button, which closes the guide. */
const focusMainButton = (event: Event) => {
  const main = event.currentTarget instanceof HTMLElement ? event.currentTarget.querySelector<HTMLElement>("[data-main]") : null;
  if (!main) return;
  event.preventDefault();
  main.focus();
};

/** The guide: its list of chapters, or one step that points at an element of the screen. Mounted once in the app. */
export function GuideHost() {
  const pathname = usePathname() ?? "";
  const { data: workspaces } = useWorkspaces();
  const { workspaceSlug, rest: here } = parseRoute(pathname);
  const slug = workspaceSlug || (pickDefaultWorkspaceSlug(workspaces) ?? "");
  const workspace = workspaces?.find((candidate) => candidate.slug === slug);
  const { capabilities, isSuccess: isRightsKnown } = useMyCapabilities(workspace?.id);
  const isGuest = useIsGuest(workspace?.id);
  const { data: me } = useMe();
  const { data: progress, isSuccess: isProgressKnown } = useUserPreference<GuidePreference>(GUIDE_PREFERENCE_KEY);
  const { mutate: save } = useSetUserPreference();
  const { view, welcomedUserId, openList, welcome, openStep, close } = useGuideStore();
  const isFullScreen = useLayoutStore((state) => state.fullScreen);

  const chapters = chaptersFor({ capabilities, isGuest, isPersonal: workspace?.isPersonal ?? false });
  const done = progress?.done ?? [];
  const chapter = view.kind === "chapter" ? chapters.find(({ id }) => id === view.id) : undefined;
  const step = view.kind === "chapter" ? chapter?.steps[view.step] : undefined;

  // The first time somebody new is in a workspace. Each run of the demo makes a new visitor, so it opens there every time.
  const newcomerId =
    workspaceSlug !== "" && isProgressKnown && progress === null && isRightsKnown && !isFullScreen &&
    me !== undefined && isNewAccount(me.createdAt) && me.id !== welcomedUserId
      ? me.id
      : null;
  useEffect(() => {
    if (newcomerId) welcome(newcomerId);
  }, [newcomerId, welcome]);

  // A chapter that is not there any more (the role changed): back to the list.
  const isLost = view.kind === "chapter" && isRightsKnown && !step;
  useEffect(() => {
    if (isLost) openList();
  }, [isLost, openList]);

  const remember = (finished?: string) => {
    // Without the stored progress, saving would replace it: better no tick than all of them gone.
    if (!isProgressKnown) return;
    if (progress?.welcomed && (!finished || done.includes(finished))) return;
    const value: GuidePreference = { welcomed: true, done: finished ? [...new Set([...done, finished])] : done };
    save({ key: GUIDE_PREFERENCE_KEY, value });
  };

  const goTo = async (target: GuideChapter, index: number) => {
    const path = target.steps[index]?.path;
    if (path && !isAt(path, here) && !(await mayLeavePage())) return false;
    openStep(target.id, index);
    return true;
  };

  if (view.kind === "closed" || (view.kind === "chapter" && !step)) return null;

  return (
    <Dialog.Root
      open
      onOpenChange={(isOpen) => {
        if (isOpen) return;
        remember();
        close();
      }}
    >
      <Dialog.Portal>
        {view.kind === "chapter" && chapter && step ? (
          <GuideStepView
            workspace={workspace}
            step={step}
            chapter={chapter}
            index={view.step}
            onBack={() => void goTo(chapter, view.step - 1)}
            onNext={() => {
              if (view.step + 1 < chapter.steps.length) return void goTo(chapter, view.step + 1);
              remember(chapter.id);
              openList();
            }}
          />
        ) : (
          <GuideListView
            chapters={chapters}
            done={done}
            isWelcome={view.kind === "list" && view.isWelcome}
            onStart={(target) => void goTo(target, 0).then((isStarted) => isStarted && remember())}
          />
        )}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The list of chapters. The welcome also points at Help, where the guide is found again. */
function GuideListView(props: ComponentProps<typeof GuideList>) {
  const cardRef = useRef<HTMLDivElement>(null);
  const { box } = useSpotlight(props.isWelcome ? "help" : undefined, cardRef);
  return (
    <>
      <Backdrop box={box} />
      <DialogContent
        ref={cardRef}
        restoreFocusFallbackRef={helpButton}
        onOpenAutoFocus={focusMainButton}
        // On a phone it stands at the bottom and leaves the top bar free, where Help is.
        className="fixed bottom-3 left-1/2 z-50 flex max-h-[calc(100dvh-7rem)] w-[min(calc(100%-2rem),34rem)] -translate-x-1/2 flex-col md:bottom-auto md:top-1/2 md:max-h-[85vh] md:-translate-y-1/2 rounded-xl border border-border bg-surface shadow-xl focus:outline-none"
      >
        <GuideList {...props} />
      </DialogContent>
    </>
  );
}

/** Darkens the screen, except for the element the guide points at. */
function Backdrop({ box }: { box: Box | null }) {
  return (
    <>
      <Dialog.Overlay className={`fixed inset-0 z-50 ${box ? "" : "bg-black/50"}`} />
      {box && (
        <div
          aria-hidden
          data-testid="guide-spotlight"
          className="pointer-events-none fixed z-50 rounded-lg ring-2 ring-accent transition-all duration-200 motion-reduce:transition-none"
          style={{ ...box, boxShadow: "0 0 0 200vmax rgb(0 0 0 / 0.5)" }}
        />
      )}
    </>
  );
}

type StepViewProps = {
  workspace: { id: string; slug: string } | undefined;
  chapter: GuideChapter;
  step: GuideStep;
  index: number;
  onBack: () => void;
  onNext: () => void;
};

function GuideStepView({ workspace, chapter, step, index, onBack, onNext }: StepViewProps) {
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const companySlug = useCompanySlug();
  const needsProject = step.path?.includes(":project") ?? false;
  const { data: projects, isPending: isProjectsPending } = useProjects(needsProject ? workspace?.id : undefined);
  // One with sections shows a real board; an empty one asks to set it up first.
  const project = projects?.find(({ _count }) => _count.sections > 0) ?? projects?.[0];
  const isWaiting = needsProject && isProjectsPending;
  const path = needsProject ? project && step.path?.replace(":project", project.id) : step.path;

  // The step opens its screen. Without a project of their own to show, people read the step where they are.
  const here = parseRoute(pathname).rest.join("/");
  useEffect(() => {
    if (!workspace || !path || path === here) return;
    router.push(`${companySlug ? `/${companySlug}` : ""}/${workspace.slug}/${path}`);
    // Only when the step changes: afterwards the screen may add to its own address.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, path, workspace?.slug]);

  const cardRef = useRef<HTMLDivElement>(null);
  const { box, place } = useSpotlight(isWaiting ? undefined : step.target, cardRef);

  return (
    <>
      <Backdrop box={box} />
      <DialogContent
        ref={cardRef}
        restoreFocusFallbackRef={helpButton}
        onOpenAutoFocus={focusMainButton}
        // A click beside the card is often a try of the thing it explains: the guide stays.
        onInteractOutside={(event) => event.preventDefault()}
        className="fixed z-50 w-[min(calc(100%-1.5rem),22rem)] rounded-xl border border-border bg-surface p-4 shadow-xl focus:outline-none"
        style={place ?? { left: 0, top: 0, visibility: "hidden" }}
      >
        <GuideStepCard chapter={chapter} step={step} index={index} onBack={onBack} onNext={onNext} />
      </DialogContent>
    </>
  );
}

/** What stands in the side menu. On a phone the menu is closed: the guide points at the button that opens it. */
const IN_MENU = /^(workspace|menu|quick-gtd|nav-.+)$/;

function elementOf(target: string): Element | null {
  const marked = (name: string) => document.querySelector(`[data-guide="${CSS.escape(name)}"]`);
  return marked(target) ?? (IN_MENU.test(target) ? marked("open-menu") : null);
}

/**
 * Where the element of a step is on the screen, and where the card stands. Looks again all the time: the screen of the
 * step may still be loading, and things move while it does.
 */
function useSpotlight(target: string | undefined, cardRef: React.RefObject<HTMLDivElement | null>) {
  const [state, setState] = useState<{ box: Box | null; place: { left: number; top: number } | null }>({ box: null, place: null });

  useLayoutEffect(() => {
    let scrolledTo: Element | null = null;
    const look = () => {
      const card = cardRef.current;
      if (!card) return;
      const view = { width: window.innerWidth, height: window.innerHeight };
      const element = target ? elementOf(target) : null;
      if (element && element !== scrolledTo) {
        scrolledTo = element;
        element.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      const box = element ? visibleBox(element.getBoundingClientRect(), view) : null;
      const next = { box, place: placeCard(box, { width: card.offsetWidth, height: card.offsetHeight }, view) };
      setState((before) => (JSON.stringify(before) === JSON.stringify(next) ? before : next));
    };
    look();
    const timer = setInterval(look, LOOK_EVERY_MS);
    window.addEventListener("resize", look);
    return () => {
      clearInterval(timer);
      window.removeEventListener("resize", look);
    };
  }, [target, cardRef]);

  return state;
}

/** The part of an element that is inside the window, with a little space around it; null when nothing of it is. */
function visibleBox(rect: DOMRect, view: { width: number; height: number }): Box | null {
  if (rect.width === 0 || rect.height === 0) return null;
  const left = Math.max(rect.left - 4, 2);
  const top = Math.max(rect.top - 4, 2);
  const width = Math.min(rect.right + 4, view.width - 2) - left;
  const height = Math.min(rect.bottom + 4, view.height - 2) - top;
  return width > 8 && height > 8 ? { left, top, width, height } : null;
}
