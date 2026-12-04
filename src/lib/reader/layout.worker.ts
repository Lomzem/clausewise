import { layoutParagraph, layoutParagraphs } from '#lib/layout/index.js';
import type { LayoutRequest, LayoutResponse } from './protocol';

const layoutEach = ({ texts, options }: LayoutRequest): LayoutResponse =>
  texts.map((text) => {
    try {
      return layoutParagraph(text, options);
    } catch {
      return null;
    }
  });

const layout = (request: LayoutRequest): LayoutResponse => {
  try {
    return layoutParagraphs(request.texts, request.options);
  } catch {
    return layoutEach(request);
  }
};

addEventListener('message', (event: MessageEvent<LayoutRequest>) => {
  postMessage(layout(event.data));
});
