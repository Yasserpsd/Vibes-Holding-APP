export type Term = { slug: string; name: string };
/** One of the club's five steps (`stage.ts`). `estimated`: the site does not place the project and the adviser read the step from its description. */
export type StageTerm = Term & { estimated?: boolean };

/**
 * The only project shape that leaves the server. Built field by field from the
 * feed; founder contact data (whatsapp, email, website, pitch deck) is never copied.
 */
export type PublicProject = {
  id: number;
  number: string | null;
  slug: string | null;
  title: string;
  titleEn: string | null;
  companyName: string | null;
  companyNameEn: string | null;
  founderName: string | null;
  founderNameEn: string | null;
  excerpt: string | null;
  excerptEn: string | null;
  details: string | null;
  detailsEn: string | null;
  image: string | null;
  gallery: string[];
  sector: Term | null;
  stage: StageTerm | null;
  isGolden: boolean;
  featuredOrder: number | null;
  goldenPartnerUrl: string | null;
  hasPitchDeck: boolean;
  contactRule: string | null;
  viewsCount: number;
  modifiedAt: string | null;
  /** M116: stars + count from the ratings module; set by the routes, never by the feed mapper. */
  rating?: { stars: number | null; count: number };
};

export const PROJECT_SORTS = ['top', 'latest', 'views', 'discover', 'golden'] as const;
export type ProjectsSort = (typeof PROJECT_SORTS)[number];

export type ProjectsQuery = {
  q?: string;
  sector?: string;
  stage?: string;
  /** M107: keep only the projects whose sector (or title) matches these member interests. */
  forInterests?: string[];
  /** M298 «المشاريع التي أتابعها»: keep only these projects (an empty list = an empty page). */
  ids?: number[];
  sort: ProjectsSort;
  page: number;
  limit: number;
  /** M242: the rotation day the rotating orders are dealt under (service.ts `rotationDay`); absent = today's. */
  day?: number;
};

export type ProjectsPage = {
  items: PublicProject[];
  page: number;
  limit: number;
  total: number;
  hasMore: boolean;
  updatedAt: string | null;
  /** M242: the rotation day this page was dealt under. A client sends it back with its next page, so a list that began before midnight never repeats a project. */
  day: number;
  /** M365-7: the words really searched when the typed ones found nothing and their closest spelling did («هل تقصد»); the app ignores it today. */
  corrected?: string;
};

export type FilterOption = Term & { count: number };

export type ProjectsFilters = {
  sectors: FilterOption[];
  stages: FilterOption[];
  sorts: { key: ProjectsSort; label: string }[];
  updatedAt: string | null;
};

export type FeedSnapshot = {
  projects: PublicProject[];
  fetchedAt: string;
  /** Project id → public page on vibesholding.com. Server-side only: sent to the hub as screen context, never to the app. */
  pageUrls?: Record<string, string>;
};
