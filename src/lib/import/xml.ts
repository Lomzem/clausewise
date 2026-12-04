export const parseMarkup = (
  text: string,
  type: DOMParserSupportedType
): Document | undefined => {
  const document = new DOMParser().parseFromString(text, type);
  return document.getElementsByTagName('parsererror').length > 0
    ? undefined
    : document;
};

export const elementsByName = (root: Document | Element, localName: string) =>
  Array.from(root.getElementsByTagNameNS('*', localName));
