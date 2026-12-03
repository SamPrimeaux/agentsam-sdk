declare const initOpenCascade: (options?: {
  locateFile?: (fileName: string) => string;
  [key: string]: unknown;
}) => Promise<Record<string, any>>;
export default initOpenCascade;
