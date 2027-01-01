import { type Href, router, usePathname } from 'expo-router';
import { useIsWide } from './theme';

/** Opens something from a list. On a large screen it takes the place of what is shown next to the list. */
export function useOpen(): (href: Href) => void {
  const isWide = useIsWide();
  const isEmpty = usePathname() === '/';
  return (href) => (isWide && !isEmpty ? router.replace(href) : router.push(href));
}
