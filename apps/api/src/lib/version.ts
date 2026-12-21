/** The version of this package; the release sets TELLZM_VERSION in the images. */
export function packageVersion(): string {
  return process.env["TELLZM_VERSION"]?.trim() || "dev";
}
