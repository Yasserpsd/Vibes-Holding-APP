import { Share } from 'react-native';

import { AppButton } from '@/components/AppButton';
import { env } from '@/config/env';
import { t } from '@/i18n';
import { projectShareUrl } from '@/lib/deepLink';

/**
 * M365-11 «مشاركة المشروع»: sends the project's `/go/project/<id>` link with one formal sentence in the app's
 * language. The link opens the project in the app (after a sign-in when needed — M312 `DeepLinkResume`), or the store
 * when the app is not installed. Only the project's public name travels in the text; nothing records who shared it.
 */
export function ProjectShare({ projectId, title }: { projectId: number; title: string }) {
  const share = () => {
    const url = projectShareUrl(projectId, env.apiBaseUrl);
    void Share.share({ message: t('project.shareMessage', { title, url }) }).catch(() => undefined);
  };
  return <AppButton label={t('project.share')} icon="share-social-outline" variant="ghost" onPress={share} />;
}
