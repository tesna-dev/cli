export type Generated = {
  id: string;
  key: string;
  title: string;
  files: Record<string, string>;
  browser: boolean;
  designedFail: boolean;
  failsAtCheck: boolean;
  description: string;
};
