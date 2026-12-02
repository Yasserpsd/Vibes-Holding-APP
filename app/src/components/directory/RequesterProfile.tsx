import Ionicons from '@expo/vector-icons/Ionicons';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { Text, View } from 'react-native';

import type { CardAbout, CardView } from '@/api/directory';
import { AppButton } from '@/components/AppButton';
import { ContactActions, FlagPin, MemberFace, useDecide, VipBadge } from '@/components/directory/DirectoryParts';
import { EmblemWatermark, GlassCard, GoldHairline } from '@/components/lux';
import { entranceDelay, FadeInView, PressScale } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { t } from '@/i18n';
import { textDir, textStart } from '@/i18n/direction';
import { formatArabicDate } from '@/lib/format';
import { openLink } from '@/lib/openLink';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, spacing, typography } from '@/theme/tokens';

type IoniconName = ComponentProps<typeof Ionicons>['name'];
type WorkRow = { icon: IoniconName; label: string; value: string; onPress?: () => void };

/** A line the member wrote as a web address → what the browser opens; null when it is not one (it then reads as plain text). */
function webAddress(line: string): string | null {
  const text = line.trim();
  if (!text || /\s/.test(text)) return null;
  if (/^https?:\/\//i.test(text)) return text;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(text) ? `https://${text}` : null;
}

function Section({ title, icon, index, children }: { title: string; icon: IoniconName; index: number; children: ReactNode }) {
  return (
    <FadeInView delay={entranceDelay(index, 70)} offset={12}>
      <GlassCard radius={radii.lg} style={styles.section}>
        <View style={styles.sectionHead}>
          <View style={styles.sectionIcon}>
            <Ionicons name={icon} size={15} color={colors.goldText} />
          </View>
          <Text style={styles.sectionTitle}>{title}</Text>
        </View>
        <GoldHairline />
        {children}
      </GlassCard>
    </FadeInView>
  );
}

function Row({ icon, label, value, onPress, last = false }: { icon: IoniconName; label: string; value: string; onPress?: () => void; last?: boolean }) {
  const body = (
    <View style={[styles.row, !last && styles.rowBorder]}>
      <Ionicons name={icon} size={18} color={colors.goldLightText} />
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{label}</Text>
        <Text style={[styles.rowValue, textDir(value), onPress ? styles.rowLink : null]}>{value}</Text>
      </View>
      {onPress ? <Ionicons name="open-outline" size={16} color={colors.goldLightText} /> : null}
    </View>
  );
  if (!onPress) return body;
  return (
    <PressScale onPress={onPress} accessibilityRole="link" accessibilityLabel={`${label}: ${value}`}>
      {body}
    </PressScale>
  );
}

/**
 * M327 (owner, 2026-12-02: «لو حد بعتلي طلب تواصل اقدر ادخل اشوف كل بياناته معادا واتس اب فقط يكون واقف علي قبول مني
 * واعملها شكل حلو شيك جدا»): the requester's whole profile for the member he asked — the picture, the name, the
 * category and the country on top, then everything the server sent of his account, his message, and WhatsApp as a
 * locked row that opens with the acceptance. «قبول» and «اعتذار» are on the same page. The number is never in the
 * answer before the acceptance (the server keeps it), so there is nothing here to hide.
 */
export function RequesterProfile({ view, about, onDeclined }: { view: CardView; about: CardAbout; onDeclined: () => void }) {
  const answer = useDecide(undefined, onDeclined);
  const [explained, setExplained] = useState(false);
  const { card } = view;
  const accepted = view.relation === 'accepted';
  const requestId = view.requestId;

  const typeLabel = about.memberType === 'company' ? t('auth.register.memberType.company') : about.memberType === 'individual' ? t('auth.register.memberType.individual') : '';
  const site = webAddress(about.website);
  const socials = about.social.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const social = socials.map((line): WorkRow => {
    const address = webAddress(line);
    return { icon: 'share-social-outline', label: t('profile.social'), value: line, onPress: address ? () => void openLink(address) : undefined };
  });
  const fields: WorkRow[] = [
    { icon: 'ribbon-outline', label: t('card.category'), value: card.personaLabel },
    { icon: 'briefcase-outline', label: t('profile.jobTitle'), value: card.jobTitle },
    { icon: 'business-outline', label: t('profile.company'), value: about.company },
    { icon: 'person-outline', label: t('directory.profile.memberType'), value: typeLabel },
    { icon: 'earth-outline', label: t('profile.country'), value: about.countryName },
    { icon: 'location-outline', label: t('profile.city'), value: about.city },
    { icon: 'globe-outline', label: t('profile.website'), value: about.website, onPress: site ? () => void openLink(site) : undefined },
  ];
  const work = [...fields, ...social].filter((row) => row.value.trim() !== '');
  const hasAbout = Boolean(about.bio || card.headline || card.interests.length);

  return (
    <View style={styles.page}>
      <FadeInView offset={14}>
        <GlassCard golden radius={radii.xl} style={styles.hero}>
          <EmblemWatermark size={240} opacity={0.06} style={styles.heroMark} />
          <MemberFace card={card} size={116} />
          {card.vip ? <VipBadge style={styles.heroVip} /> : null}
          <Text style={styles.heroName}>{card.name}</Text>
          <Text style={styles.heroJob}>{[card.personaLabel, card.jobTitle].filter(Boolean).join(' · ')}</Text>
          {about.countryName ? (
            <View style={styles.heroCountry}>
              <FlagPin uri={card.flag} size={20} />
              <Text style={styles.heroCountryText}>{[about.countryName, about.city].filter(Boolean).join(' · ')}</Text>
            </View>
          ) : null}
          <View style={[styles.state, accepted && styles.stateDone]}>
            <Ionicons name={accepted ? 'checkmark-circle' : 'time-outline'} size={14} color={accepted ? colors.success : colors.goldLightText} />
            <Text style={[styles.stateText, accepted && styles.stateTextDone]}>{t(accepted ? 'directory.requests.accepted' : 'directory.profile.waiting')}</Text>
          </View>
        </GlassCard>
      </FadeInView>

      <Section title={t('directory.profile.request')} icon="chatbubble-ellipses-outline" index={1}>
        {about.note ? <Text style={[styles.note, textDir(about.note)]}>{`«${about.note}»`}</Text> : <Text style={styles.muted}>{t('directory.profile.noNote')}</Text>}
        <Text style={styles.date}>{t('directory.profile.askedAt', { date: formatArabicDate(about.askedAt.slice(0, 10)) })}</Text>
      </Section>

      <Section title={t('directory.profile.work')} icon="id-card-outline" index={2}>
        <View>
          {work.map((row, index) => (
            <Row key={`${row.label}-${index}`} icon={row.icon} label={row.label} value={row.value} onPress={row.onPress} last={index === work.length - 1} />
          ))}
        </View>
      </Section>

      {hasAbout ? (
        <Section title={t('directory.profile.about')} icon="reader-outline" index={3}>
          {about.bio ? <Text style={[styles.body, textDir(about.bio)]}>{about.bio}</Text> : null}
          {card.headline ? <Text style={[styles.headline, textDir(card.headline)]}>{card.headline}</Text> : null}
          {card.interests.length ? (
            <View style={styles.tags}>
              {card.interests.map((interest) => (
                <View key={interest.key} style={styles.tag}>
                  <Text style={styles.tagText}>{interest.label}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </Section>
      ) : null}

      <Section title={t('directory.profile.contact')} icon="call-outline" index={4}>
        {accepted ? (
          <>
            <Notice tone="success" text={t('directory.card.accepted')} />
            <ContactActions contact={view.contact} viaManagement={view.viaManagement} name={card.name} />
          </>
        ) : (
          <PressScale onPress={() => setExplained((open) => !open)} accessibilityRole="button" accessibilityLabel={`${t('directory.profile.whatsapp')}: ${t('directory.profile.locked')}`} accessibilityState={{ expanded: explained }}>
            <View style={styles.locked}>
              <View style={styles.lockedIcon}>
                <Ionicons name="logo-whatsapp" size={20} color={colors.textMuted} />
              </View>
              <View style={styles.rowText}>
                <Text style={styles.lockedLabel}>{t('directory.profile.whatsapp')}</Text>
                <Text style={styles.lockedDots}>{'•••• ••• ••••'}</Text>
              </View>
              <View style={styles.lockedPill}>
                <Ionicons name="lock-closed" size={12} color={colors.goldLightText} />
                <Text style={styles.lockedPillText}>{t('directory.profile.locked')}</Text>
              </View>
            </View>
            {explained ? <Text style={styles.lockedWhy}>{t('directory.profile.lockedWhy')}</Text> : null}
          </PressScale>
        )}
      </Section>

      {!accepted && requestId ? (
        <FadeInView delay={entranceDelay(5, 70)} offset={12}>
          <View style={styles.decide}>
            {answer.error ? <Notice tone="warning" text={answer.error} /> : null}
            <Text style={styles.decideText}>{t('directory.profile.decide')}</Text>
            <View style={styles.decideRow}>
              <AppButton style={styles.decideButton} label={t('directory.requests.accept')} icon="checkmark-circle-outline" loading={answer.busy} onPress={() => answer.decide(requestId, card.name, true)} />
              <AppButton style={styles.decideButton} label={t('directory.requests.decline')} variant="outline" disabled={answer.busy} onPress={() => answer.decide(requestId, card.name, false)} />
            </View>
          </View>
        </FadeInView>
      ) : null}
    </View>
  );
}

const styles = themedStyles(() => ({
  page: { gap: spacing.md },
  hero: { alignItems: 'center', gap: spacing.xs, paddingVertical: spacing.xl, paddingHorizontal: spacing.md },
  heroMark: { position: 'absolute', top: -30, alignSelf: 'center' },
  heroVip: { alignSelf: 'center', marginTop: spacing.sm },
  heroName: { ...typography.title, color: colors.textPrimary, textAlign: 'center', marginTop: spacing.xs },
  heroJob: { fontFamily: fonts.medium, fontSize: 15, lineHeight: 24, color: colors.goldLightText, textAlign: 'center' },
  heroCountry: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, marginTop: 2 },
  heroCountryText: { ...typography.caption, color: colors.textSecondary },
  state: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: spacing.sm, paddingVertical: 4, paddingHorizontal: spacing.md, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.borderGoldSoft, backgroundColor: colors.goldFaint },
  stateDone: { borderColor: colors.success },
  stateText: { ...typography.caption, fontFamily: fonts.medium, color: colors.goldLightText },
  stateTextDone: { color: colors.success },
  section: { gap: spacing.sm, padding: spacing.md },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  sectionIcon: { width: 28, height: 28, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.borderGoldSoft, backgroundColor: colors.goldFaint },
  sectionTitle: { flex: 1, fontFamily: fonts.bold, fontSize: 15, lineHeight: 24, color: colors.goldLightText, textAlign: textStart },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: colors.border },
  rowText: { flex: 1, gap: 1 },
  rowLabel: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  rowValue: { fontFamily: fonts.medium, fontSize: 15, lineHeight: 24, color: colors.textPrimary },
  rowLink: { color: colors.goldLightText },
  note: { ...typography.body, color: colors.textPrimary },
  muted: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  date: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  body: { ...typography.body, color: colors.textPrimary },
  headline: { ...typography.body, color: colors.textSecondary },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  tag: { paddingVertical: 3, paddingHorizontal: spacing.sm, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.borderGoldSoft, backgroundColor: colors.goldFaint },
  tagText: { ...typography.caption, color: colors.goldLightText },
  locked: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.sm, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceElevated },
  lockedIcon: { width: 38, height: 38, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.border },
  lockedLabel: { fontFamily: fonts.medium, fontSize: 15, lineHeight: 24, color: colors.textSecondary, textAlign: textStart },
  lockedDots: { fontFamily: fonts.bold, fontSize: 14, lineHeight: 20, letterSpacing: 2, color: colors.textFaint, textAlign: textStart },
  lockedPill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 3, paddingHorizontal: spacing.sm, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.borderGoldSoft, backgroundColor: colors.goldFaint },
  lockedPillText: { ...typography.caption, color: colors.goldLightText },
  lockedWhy: { ...typography.caption, color: colors.textSecondary, textAlign: textStart, marginTop: spacing.sm },
  decide: { gap: spacing.sm },
  decideText: { ...typography.caption, color: colors.textSecondary, textAlign: 'center' },
  decideRow: { flexDirection: 'row', gap: spacing.sm },
  decideButton: { flex: 1 },
}));
