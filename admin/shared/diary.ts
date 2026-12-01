export const DEFAULT_DIARY_VISIBILITY = "invite";

export type DiaryFields = {
  title: string;
  body: string;
  date: string;
  tags: string[];
  description: string;
  visibility: "owner" | "invite";
};

export type DiarySummary = Pick<
  DiaryFields,
  "title" | "date" | "tags" | "description"
> & {
  id: string;
};

export type Diary = DiarySummary &
  DiaryFields & {
    archived: 0 | 1;
    created: string;
    updated: string;
  };

export type DiaryMedia = {
  id: string;
  name: string;
  type: string;
  url: string;
};

export type DiaryInvite = {
  id: string;
  label: string;
  token_hint: string;
  scope: "all" | "selected";
  diary_ids: string[];
  max_views: number | null;
  view_count: number;
  expires_at: string | null;
  revoked: 0 | 1;
  note: string;
  created: string;
  last_used: string | null;
  status: "active" | "revoked" | "expired" | "exhausted";
  unique_ips: number;
  unique_devices: number;
};

export type DiaryView = {
  id: string;
  diary_id: string | null;
  diary_title: string | null;
  invite_id: string | null;
  viewer_label: string | null;
  action: "list" | "read" | "denied";
  ip: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  user_agent: string | null;
  device: string | null;
  referer: string | null;
  viewed_at: string;
};
