import * as fs from "fs";
import * as path from "path";
import type { Prisma, PrismaClient } from "@prisma/client";

type GalleryDb = PrismaClient | Prisma.TransactionClient;

const CATEGORIES = [
  { slug: "business-planning", name: "Business Planning", nameAr: "تخطيط الأعمال", icon: "Briefcase", sortOrder: 0 },
  { slug: "marketing", name: "Marketing", nameAr: "التسويق", icon: "Megaphone", sortOrder: 1 },
  { slug: "media", name: "Media Plans", nameAr: "خطط إعلامية", icon: "Radio", sortOrder: 2 },
  { slug: "product", name: "Product", nameAr: "المنتج", icon: "Package", sortOrder: 3 },
  { slug: "sales", name: "Sales", nameAr: "المبيعات", icon: "TrendingUp", sortOrder: 4 },
  { slug: "operations", name: "Operations", nameAr: "العمليات", icon: "Settings", sortOrder: 5 },
  { slug: "hr", name: "HR", nameAr: "الموارد البشرية", icon: "Users", sortOrder: 6 },
  { slug: "meetings", name: "Meetings", nameAr: "الاجتماعات", icon: "Calendar", sortOrder: 7 },
  { slug: "consulting", name: "Consulting", nameAr: "الاستشارات", icon: "MessageSquare", sortOrder: 8 },
];

type TemplateFixture = {
  name: string;
  nameAr?: string;
  description: string;
  descriptionAr?: string;
  icon: string;
  locale: string;
  tags: string[];
  category: string;
  variables: unknown[];
  actions: unknown[];
  conditions: unknown[];
  blocks: unknown[];
};

/** `data/templates` at the root of the repository, or of the image. */
function galleryFolder(): string | null {
  const places = ["data/templates", "../../data/templates"].map((place) => path.resolve(process.cwd(), place));
  return places.find((place) => fs.existsSync(place)) ?? null;
}

export async function seedGallery(prisma: GalleryDb, systemUserId: string): Promise<{ categories: number; templates: number }> {
  let categoryCount = 0;
  let templateCount = 0;

  const dataDir = galleryFolder();
  if (!dataDir) return { categories: 0, templates: 0 };

  // The published source carries a part of the templates: a category without any is not shown.
  for (const cat of CATEGORIES) {
    const catDir = path.join(dataDir, cat.slug);
    if (!fs.existsSync(catDir)) continue;
    await prisma.pageTemplateCategory.upsert({
      where: { slug: cat.slug },
      update: { name: cat.name, nameAr: cat.nameAr, icon: cat.icon, sortOrder: cat.sortOrder },
      create: { ...cat },
    });
    categoryCount++;

    const files = fs.readdirSync(catDir).filter(f => f.endsWith(".json"));
    for (const file of files) {
      const fixture: TemplateFixture = JSON.parse(fs.readFileSync(path.join(catDir, file), "utf-8"));
      const category = await prisma.pageTemplateCategory.findUnique({ where: { slug: fixture.category || cat.slug } });

      const existing = await prisma.pageTemplate.findFirst({
        where: { name: fixture.name, workspaceId: null, deletedAt: null },
      });

      if (existing) continue;

      const template = await prisma.pageTemplate.create({
        data: {
          workspaceId: null,
          name: fixture.name,
          description: fixture.description,
          icon: fixture.icon,
          categoryId: category?.id ?? null,
          locale: fixture.locale ?? "en",
          visibility: "public",
          status: "published",
          tags: fixture.tags ?? [],
          authorId: systemUserId,
        },
      });

      await prisma.pageTemplateVersion.create({
        data: {
          templateId: template.id,
          version: 1,
          blocks: fixture.blocks as object,
          variables: fixture.variables as object,
          actions: fixture.actions as object,
          conditions: fixture.conditions as object,
        },
      });

      templateCount++;
    }
  }

  return { categories: categoryCount, templates: templateCount };
}
