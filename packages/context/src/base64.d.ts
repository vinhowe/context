// A file imported as its bytes in base64 (vite.config.ts base64).
declare module "*?base64" {
  const bytes: string;
  export default bytes;
}
