/** Public address of avatars that are stored in the database instead of on disk. */
export const AVATAR_IMAGE_ROUTE = '/api/v1/auth/avatars/';

/**
 * SQL for a user's displayable avatar address. A Base64 image becomes a short
 * link whose last part is the md5 of the image: it changes with the picture, so
 * browsers may keep the image for good, and it cannot be guessed.
 */
export const AVATAR_URL_SQL = (alias: string): string =>
  `CASE WHEN ${alias}.avatar_url LIKE 'data:%'
        THEN '${AVATAR_IMAGE_ROUTE}' || ${alias}.id::text || '/' || md5(${alias}.avatar_url)
        ELSE ${alias}.avatar_url END`;
