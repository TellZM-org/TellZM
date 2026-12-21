import { z } from "zod";

/** `/uploads/…` or `/thumbnails/…` without a way out of the folder. */
const FILE_PATH = /^\/(?:uploads|thumbnails)\/(?!.*\.\.)[^\s\\]+$/;

/** A complete address, or the path under which an installation serves an uploaded file. */
export const storedFileAddressSchema = z
  .string()
  .refine((value) => FILE_PATH.test(value) || z.string().url().safeParse(value).success, {
    message: "Must be a complete address or a path that starts with /uploads/",
  });
