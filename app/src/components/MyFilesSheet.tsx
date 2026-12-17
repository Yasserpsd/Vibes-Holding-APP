import Ionicons from '@expo/vector-icons/Ionicons';
import { router, type Href } from 'expo-router';
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { fileIcon, formatFileSize, useMyFiles, type LibraryFile } from '@/api/files';
import { AppButton } from '@/components/AppButton';
import { Notice } from '@/components/Notice';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, radii, spacing, typography } from '@/theme/tokens';

/** The kind's name (السجل التجاري / العرض التقديمي / عقد التأسيس / أخرى). */
export function fileKindLabel(kind: LibraryFile['kind']): string {
  return t(`files.kind.${kind}` as const);
}

/** What a document is called in a list: the member's own name for it, else its file name. */
export function fileTitle(file: LibraryFile): string {
  return file.label || file.filename;
}

type Props = { open: boolean; onClose: () => void; onPick: (file: LibraryFile) => void };

/**
 * M365-17 «اختر من ملفاتي»: the member's documents in a bottom sheet beside a form's normal file picker. One tap
 * attaches the chosen document (the caller asks the server for the form's own copy).
 */
export function MyFilesSheet({ open, onClose, onPick }: Props) {
  const insets = useSafeAreaInsets();
  const files = useMyFiles(open);
  const list = files.data ?? [];
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={[styles.sheet, { paddingBottom: insets.bottom + spacing.md }]} onPress={() => undefined}>
          <View style={styles.grabber} />
          <View style={styles.titleRow}>
            <Ionicons name="folder-open-outline" size={18} color={colors.gold} />
            <Text style={styles.title}>{t('files.pickTitle')}</Text>
          </View>
          {files.isLoading ? <ActivityIndicator color={colors.gold} /> : null}
          {files.error ? <Notice tone="warning" text={t('files.loadFailed')} /> : null}
          {files.data && list.length === 0 ? <Text style={styles.empty}>{t('files.sheetEmpty')}</Text> : null}
          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            {list.map((file) => (
              <Pressable
                key={file.id}
                onPress={() => onPick(file)}
                style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                accessibilityRole="button"
                accessibilityLabel={`${fileKindLabel(file.kind)}: ${fileTitle(file)}`}
              >
                <Ionicons name={fileIcon(file.contentType)} size={22} color={colors.gold} />
                <View style={styles.rowText}>
                  <Text style={styles.rowTitle} numberOfLines={1}>
                    {fileTitle(file)}
                  </Text>
                  <Text style={styles.rowMeta} numberOfLines={1}>
                    {`${fileKindLabel(file.kind)} · ${formatFileSize(file.size)}`}
                  </Text>
                </View>
                <Ionicons name="attach" size={18} color={colors.textMuted} />
              </Pressable>
            ))}
          </ScrollView>
          <AppButton
            label={t('files.manage')}
            variant="outline"
            icon="folder-outline"
            onPress={() => {
              onClose();
              router.push('/files' as Href);
            }}
          />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = themedStyles(() => ({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.72)', justifyContent: 'flex-end' },
  sheet: {
    maxHeight: '80%',
    gap: spacing.sm,
    padding: spacing.md,
    borderTopStartRadius: radii.xl,
    borderTopEndRadius: radii.xl,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: colors.borderGold,
    backgroundColor: colors.surfaceElevated,
  },
  grabber: { alignSelf: 'center', width: 44, height: 4, borderRadius: 2, backgroundColor: colors.border },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { ...typography.subtitle, color: colors.gold, flex: 1, textAlign: textStart },
  empty: { ...typography.body, color: colors.textSecondary, textAlign: textStart },
  body: { flexGrow: 0, marginHorizontal: -spacing.md },
  bodyContent: { gap: spacing.sm, paddingVertical: spacing.sm, paddingHorizontal: spacing.md },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  rowPressed: { borderColor: colors.borderGold, backgroundColor: colors.goldSoft },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { ...typography.body, color: colors.textPrimary, textAlign: textStart },
  rowMeta: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
}));
