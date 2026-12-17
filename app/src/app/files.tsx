import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { errorMessage } from '@/api/client';
import { documentPicker, FILE_KINDS, fileIcon, filesApi, formatFileSize, pickDocument, uploadToLibrary, useFilesRefresh, useMyFiles, type FileKind, type LibraryFile } from '@/api/files';
import { UploadCancelledError } from '@/api/forms';
import { useAuth } from '@/auth/AuthProvider';
import { AppButton } from '@/components/AppButton';
import { Chip } from '@/components/Chip';
import { FormField } from '@/components/FormField';
import { LockedNotice } from '@/components/LockedNotice';
import { GlassCard } from '@/components/lux';
import { fileKindLabel, fileTitle } from '@/components/MyFilesSheet';
import { Notice } from '@/components/Notice';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { formatArabicDate } from '@/lib/format';
import { openLink } from '@/lib/openLink';
import { themedStyles } from '@/theme/styles';
import { colors, radii, spacing, typography } from '@/theme/tokens';

/**
 * M365-17 «ملفاتي»: the member keeps his documents (commercial register, pitch deck, articles of association…) once,
 * and every form with an attachment offers «اختر من ملفاتي» beside its own picker. Private to him: the management sees
 * a document only after he attached it to a request. Deleting a document here never touches a request already sent.
 */
export default function FilesScreen() {
  const { status } = useAuth();
  const files = useMyFiles(status === 'signedIn');

  if (status === 'guest') {
    return (
      <Screen title={t('files.title')}>
        <LockedNotice text={t('files.guest')} guest />
      </Screen>
    );
  }
  if (!files.data) {
    return (
      <Screen title={t('files.title')}>
        <StateView loading={status === 'loading' || files.isLoading} error={files.error} onRetry={() => void files.refetch()} />
      </Screen>
    );
  }
  return <Library files={files.data} />;
}

function Library({ files }: { files: LibraryFile[] }) {
  const refresh = useFilesRefresh();
  const [choosing, setChoosing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState<LibraryFile | null>(null);
  const run = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      run.current?.abort();
      run.current = null;
    },
    [],
  );

  const upload = async (kind: FileKind) => {
    setChoosing(false);
    setProblem(null);
    const picked = await pickDocument().catch(() => null);
    if (!picked) return;
    if (picked === 'badType') return setProblem(t('files.badType'));
    if (picked === 'tooBig') return setProblem(t('form.file.tooBig'));
    const current = new AbortController();
    run.current = current;
    setProgress(0);
    setUploading(true);
    try {
      await uploadToLibrary(picked, kind, {
        signal: current.signal,
        onProgress: (fraction) => {
          if (run.current === current) setProgress(fraction);
        },
      });
      if (run.current === current) await refresh();
    } catch (cause) {
      if (run.current !== current || cause instanceof UploadCancelledError) return;
      setProblem(errorMessage(cause) || t('form.file.failed'));
    } finally {
      if (run.current === current) {
        run.current = null;
        setUploading(false);
      }
    }
  };

  const cancel = () => {
    run.current?.abort();
    run.current = null;
    setUploading(false);
    setProgress(0);
  };

  const act = async (mark: string, work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(mark);
    setProblem(null);
    try {
      await work();
    } catch (cause) {
      setProblem(errorMessage(cause) || t('files.failed'));
    } finally {
      setBusy(null);
    }
  };

  const open = (file: LibraryFile) => act(`open:${file.id}`, async () => openLink((await filesApi.link(file.id)).url));

  const remove = (file: LibraryFile) =>
    Alert.alert(t('files.deleteTitle'), t('files.deleteBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('files.delete'),
        style: 'destructive',
        onPress: () =>
          void act(`delete:${file.id}`, async () => {
            await filesApi.remove(file.id);
            await refresh();
          }),
      },
    ]);

  const percent = Math.round(progress * 100);
  const groups = FILE_KINDS.map((kind) => ({ kind, files: files.filter((file) => file.kind === kind) })).filter((group) => group.files.length > 0);

  return (
    <Screen title={t('files.title')}>
      {problem ? <Notice tone="warning" text={problem} /> : null}

      {uploading ? (
        <GlassCard style={styles.uploadCard}>
          <View style={styles.busyRow}>
            <ActivityIndicator color={colors.gold} />
            <Text style={styles.busyText}>{percent > 0 ? `${t('form.file.uploading')} ${percent}%` : t('form.file.uploading')}</Text>
          </View>
          {percent > 0 ? (
            <View style={styles.track} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: percent }}>
              <View style={[styles.trackFill, { width: `${percent}%` }]} />
            </View>
          ) : null}
          <AppButton label={t('common.cancel')} variant="outline" icon="close-outline" onPress={cancel} />
        </GlassCard>
      ) : documentPicker ? (
        <AppButton label={t('files.upload')} icon="cloud-upload-outline" disabled={Boolean(busy)} onPress={() => setChoosing(true)} />
      ) : (
        <Notice tone="info" text={t('files.unavailable')} />
      )}

      {files.length === 0 ? <Text style={styles.empty}>{t('files.empty')}</Text> : null}

      {groups.map((group) => (
        <View key={group.kind} style={styles.group}>
          <Text style={styles.groupTitle}>{fileKindLabel(group.kind)}</Text>
          {group.files.map((file) => (
            <GlassCard key={file.id} style={styles.card}>
              <View style={styles.cardHead}>
                <Ionicons name={fileIcon(file.contentType)} size={24} color={colors.gold} />
                <View style={styles.cardText}>
                  <Text style={styles.cardTitle} numberOfLines={2}>
                    {fileTitle(file)}
                  </Text>
                  <Text style={styles.cardMeta} numberOfLines={1}>
                    {`${formatArabicDate(file.createdAt)} · ${formatFileSize(file.size)}`}
                  </Text>
                </View>
              </View>
              <View style={styles.actions}>
                <IconAction icon="eye-outline" label={t('files.open')} busy={busy === `open:${file.id}`} onPress={() => void open(file)} />
                <IconAction icon="create-outline" label={t('files.rename')} onPress={() => setEditing(file)} />
                <IconAction icon="trash-outline" label={t('files.delete')} busy={busy === `delete:${file.id}`} danger onPress={() => remove(file)} />
              </View>
            </GlassCard>
          ))}
        </View>
      ))}

      <KindSheet open={choosing} onClose={() => setChoosing(false)} onPick={(kind) => void upload(kind)} />
      {editing ? (
        <RenameSheet
          file={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await refresh();
          }}
        />
      ) : null}
    </Screen>
  );
}

function IconAction({ icon, label, onPress, busy = false, danger = false }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; busy?: boolean; danger?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={busy} style={({ pressed }) => [styles.action, pressed && styles.actionPressed]} accessibilityRole="button" accessibilityLabel={label} hitSlop={6}>
      {busy ? <ActivityIndicator size="small" color={colors.gold} /> : <Ionicons name={icon} size={18} color={danger ? colors.danger : colors.gold} />}
      <Text style={[styles.actionText, danger && styles.actionDanger]}>{label}</Text>
    </Pressable>
  );
}

/** The kind of the next upload — one tap, then the phone's picker opens. */
function KindSheet({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (kind: FileKind) => void }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={[styles.sheet, { paddingBottom: insets.bottom + spacing.md }]} onPress={() => undefined}>
          <View style={styles.grabber} />
          <Text style={styles.sheetTitle}>{t('files.chooseKind')}</Text>
          {FILE_KINDS.map((kind) => (
            <AppButton key={kind} label={fileKindLabel(kind)} variant="outline" icon={kind === 'other' ? 'document-outline' : 'document-text-outline'} onPress={() => onPick(kind)} />
          ))}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** The member's own name for a document, and its kind. Inside a Modal, Android needs `height` (memory: keyboard). */
function RenameSheet({ file, onClose, onSaved }: { file: LibraryFile; onClose: () => void; onSaved: () => Promise<void> }) {
  const insets = useSafeAreaInsets();
  const [label, setLabel] = useState(file.label || file.filename);
  const [kind, setKind] = useState<FileKind>(file.kind);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setProblem(null);
    try {
      const trimmed = label.trim();
      await filesApi.rename(file.id, { label: trimmed === file.filename ? '' : trimmed, kind });
      await onSaved();
    } catch (cause) {
      setProblem(errorMessage(cause) || t('files.failed'));
      setSaving(false);
    }
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <Pressable style={styles.backdrop} onPress={onClose}>
          <Pressable style={[styles.sheet, { paddingBottom: insets.bottom + spacing.md }]} onPress={() => undefined}>
            <View style={styles.grabber} />
            <Text style={styles.sheetTitle}>{t('files.rename')}</Text>
            <FormField label={t('files.labelField')} value={label} onChangeText={setLabel} maxLength={80} returnKeyType="done" />
            <View style={styles.chips}>
              {FILE_KINDS.map((option) => (
                <Chip key={option} label={fileKindLabel(option)} selected={kind === option} onPress={() => setKind(option)} />
              ))}
            </View>
            {problem ? <Notice tone="warning" text={problem} /> : null}
            <AppButton label={t('files.save')} icon="checkmark-outline" loading={saving} disabled={saving} onPress={() => void save()} />
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = themedStyles(() => ({
  flex: { flex: 1 },
  empty: { ...typography.body, color: colors.textSecondary, textAlign: textStart },
  uploadCard: { gap: spacing.sm, padding: spacing.md },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  busyText: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  track: { height: 6, borderRadius: radii.pill, backgroundColor: colors.border, overflow: 'hidden' },
  trackFill: { height: 6, borderRadius: radii.pill, backgroundColor: colors.gold },
  group: { gap: spacing.sm },
  groupTitle: { ...typography.subtitle, color: colors.gold, textAlign: textStart },
  card: { gap: spacing.sm, padding: spacing.md },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  cardText: { flex: 1, gap: 2 },
  cardTitle: { ...typography.body, color: colors.textPrimary, textAlign: textStart },
  cardMeta: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
  },
  actionPressed: { borderColor: colors.borderGold, backgroundColor: colors.goldSoft },
  actionText: { ...typography.caption, color: colors.textSecondary },
  actionDanger: { color: colors.danger },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.72)', justifyContent: 'flex-end' },
  sheet: {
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
  sheetTitle: { ...typography.subtitle, color: colors.gold, textAlign: textStart },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
}));
