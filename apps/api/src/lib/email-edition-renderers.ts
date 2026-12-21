export type EditionEmailRenderResult = { subject: string; html: Promise<string> };

type EditionEmailRenderer = (data: unknown) => EditionEmailRenderResult | null;

const renderers = new Map<string, EditionEmailRenderer>();

export function registerEditionEmailRenderer(type: string, renderer: EditionEmailRenderer): void {
  if (renderers.has(type)) {
    throw new Error(`Duplicate edition email renderer for type "${type}"`);
  }
  renderers.set(type, renderer);
}

export function tryEditionEmailRender(data: { type: string }): EditionEmailRenderResult | null {
  const renderer = renderers.get(data.type);
  return renderer ? renderer(data) : null;
}
