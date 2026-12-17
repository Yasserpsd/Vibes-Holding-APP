import Ionicons from '@expo/vector-icons/Ionicons';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { NOTE_MAX_CHARS, notedProjectsKey, projectNoteKey, projectNotesApi, useProjectNote, type ProjectNote as Note } from '@/api/projectNotes';
import { useAuth } from '@/auth/AuthProvider';
import { useFieldScroll } from '@/components/Screen';
import { t } from '@/i18n';
import { inputStart, textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

/** The pause in the typing after which the note is saved. */
const SAVE_AFTER_MS = 900;

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/**
 * M365-16 «ملاحظاتي»: the member's private note on this project, next to «متابعة المشروع». Saved by itself a moment
 * after the typing pauses (and when the box loses focus or the page closes), with a clear «جارٍ الحفظ… / حُفظت» line.
 * The sentence that says only he can read it shows when the box is tapped (memory form-hints-on-tap); the lock beside
 * the title says it without words. A guest sees nothing: there is no account to keep the note under.
 */
export function ProjectNote({ projectId }: { projectId: number }) {
  const { status, me } = useAuth();
  const account = status === 'signedIn' ? String(me?.id ?? 'me') : null;
  if (!account) return null;
  // Keyed by account and project: a new account or project starts a fresh box with its own state.
  return <NoteBox key={`${account}:${projectId}`} account={account} projectId={projectId} />;
}

function NoteBox({ account, projectId }: { account: string; projectId: number }) {
  const query = useProjectNote(account, projectId);
  // The stored note fills the box once; after that the editor owns the text.
  if (!query.isSuccess) return null;
  return <NoteEditor account={account} projectId={projectId} initial={query.data.note?.text ?? ''} />;
}

function NoteEditor({ account, projectId, initial }: { account: string; projectId: number; initial: string }) {
  const queryClient = useQueryClient();
  const scroller = useFieldScroll();
  const row = useRef<View | null>(null);
  const [text, setText] = useState(initial);
  const [focused, setFocused] = useState(false);
  const [state, setState] = useState<SaveState>('idle');
  // What the server holds now, what was typed last, and whether newer typing waits behind the save in flight.
  const saved = useRef(initial);
  const latest = useRef(initial);
  const inFlight = useRef(false);
  const again = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alive = useRef(true);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    try {
      do {
        again.current = false;
        const sending = latest.current;
        if (sending.trim() === saved.current.trim()) {
          if (alive.current) setState((current) => (current === 'saving' ? 'saved' : current));
          break;
        }
        if (alive.current) setState('saving');
        try {
          const { note } = await projectNotesApi.save(projectId, sending);
          saved.current = sending;
          queryClient.setQueryData<{ note: Note | null }>(projectNoteKey(account, projectId), { note });
          // The «أتابعها» marker follows: a note added or emptied changes the account's noted list.
          queryClient.setQueryData<{ ids: number[] }>(notedProjectsKey(account), (old) => {
            if (!old) return old;
            const others = old.ids.filter((id) => id !== projectId);
            return { ids: note ? [projectId, ...others] : others };
          });
          if (alive.current) setState('saved');
        } catch {
          if (alive.current) setState('error');
          break;
        }
      } while (again.current);
    } finally {
      inFlight.current = false;
    }
  }, [account, projectId, queryClient]);

  const onChange = (value: string) => {
    setText(value);
    latest.current = value;
    setState('idle');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), SAVE_AFTER_MS);
  };

  // Leaving the page saves what is still waiting (the answer lands in the cache even after the page is gone).
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(timer.current);
      if (latest.current.trim() !== saved.current.trim()) void flush();
    };
  }, [flush]);

  return (
    <View ref={row} style={styles.wrap}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Ionicons name="lock-closed-outline" size={15} color={colors.goldDark} />
          <Text style={styles.title} numberOfLines={1}>
            {t('project.noteTitle')}
          </Text>
        </View>
        <SaveLine state={state} onRetry={() => void flush()} />
      </View>
      <TextInput
        style={[styles.input, { textAlign: inputStart() }, focused ? styles.inputFocused : null]}
        value={text}
        onChangeText={onChange}
        placeholder={t('project.notePlaceholder')}
        placeholderTextColor={colors.textFaint}
        multiline
        maxLength={NOTE_MAX_CHARS}
        textAlignVertical="top"
        accessibilityLabel={t('project.noteTitle')}
        onFocus={() => {
          setFocused(true);
          scroller?.focus(row.current);
        }}
        onBlur={() => {
          setFocused(false);
          scroller?.blur(row.current);
          void flush();
        }}
      />
      {focused ? <Text style={styles.hint}>{t('project.notePrivate')}</Text> : null}
    </View>
  );
}

function SaveLine({ state, onRetry }: { state: SaveState; onRetry: () => void }) {
  if (state === 'saving') return <Text style={styles.status}>{t('project.noteSaving')}</Text>;
  if (state === 'saved')
    return (
      <View style={styles.titleRow}>
        <Ionicons name="checkmark-circle" size={14} color={colors.success} />
        <Text style={[styles.status, styles.saved]}>{t('project.noteSaved')}</Text>
      </View>
    );
  if (state === 'error')
    return (
      <Pressable onPress={onRetry} accessibilityRole="button" hitSlop={8} style={styles.retry}>
        <Text style={[styles.status, styles.error]}>{t('project.noteFailed')}</Text>
      </Pressable>
    );
  return null;
}

const styles = themedStyles(() => ({
  wrap: { gap: spacing.xs },
  header: { flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' as const, gap: spacing.sm },
  titleRow: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 6 },
  title: { ...typography.label, color: colors.textPrimary, textAlign: textStart },
  status: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  saved: { color: colors.success },
  error: { color: colors.danger },
  retry: { flexShrink: 1 },
  input: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 24,
    color: colors.textPrimary,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    minHeight: 96,
    maxHeight: 220,
  },
  inputFocused: { borderColor: colors.gold },
  hint: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
}));
