// M341 «تجربة العضو»: mirrors server/src/journey (config.ts, checklist.ts, satisfaction.ts).
export type JourneyBi = { ar: string; en: string };
export type JourneyStepKey = 'profile' | 'interests' | 'booking' | 'advisor';
export type JourneyStep = { key: JourneyStepKey; on: boolean; title: JourneyBi; hint: JourneyBi };

export type JourneyConfig = {
  checklist: { enabled: boolean; days: number; title: JourneyBi; subtitle: JourneyBi; steps: JourneyStep[] };
  satisfaction: { enabled: boolean; days: number; question: JourneyBi; noteHint: JourneyBi; thanks: JourneyBi };
};

export type JourneySubjectKind = 'meetup' | 'service';

export type JourneyReport = {
  config: JourneyConfig;
  routes: Record<JourneyStepKey, string>;
  checklist: { seen: number; open: number; completed: number; dismissed: number; steps: Record<JourneyStepKey, number> };
  satisfaction: {
    liveAt: string | null;
    total: number;
    average: number | null;
    dismissed: number;
    /** How many answers gave 1, 2, 3, 4 and 5. */
    scores: number[];
    groups: { group: string; kind: JourneySubjectKind; title: string; count: number; average: number; low: number; lastAt: string }[];
    low: { subject: string; kind: JourneySubjectKind; title: string; contactId: number; name: string; phone: string; score: number; note: string; at: string }[];
  };
};
