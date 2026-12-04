export type BasePath = '' | `/${string}`;

export const parseBasePath = (value: string | undefined): BasePath => {
  if (value === undefined || value === '') return '';
  if (value.startsWith('/') && !value.endsWith('/')) return value as BasePath;
  throw new Error(
    `BASE_PATH must be empty or start with "/" and not end with "/", got "${value}"`
  );
};

export const basePath = parseBasePath(process.env.BASE_PATH);
