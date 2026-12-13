import Ionicons from '@expo/vector-icons/Ionicons';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import { ApiError, errorMessage } from '@/api/client';
import { reportServiceRequest, useService, type Service, type ServiceAction, type ServiceField, type ServiceOption } from '@/api/content';
import { amountLabel, paymentsApi, useMonthlyDeal } from '@/api/payments';
import { useAuth } from '@/auth/AuthProvider';
import { ClampText } from '@/components/ClampText';
import { useAdvisorScreen, useAskAdvisor } from '@/components/advisor/AskAdvisor';
import { AppButton } from '@/components/AppButton';
import { Chip } from '@/components/Chip';
import { RequiredMark } from '@/components/form/FormParts';
import { FormField } from '@/components/FormField';
import { LockedNotice } from '@/components/LockedNotice';
import { SarText } from '@/components/SarText';
import { UpsellCard } from '@/components/MembershipUpsell';
import { MonthlyDealBadge } from '@/components/MonthlyDeal';
import { PaperCard, usePaper } from '@/components/paper';
import { entranceDelay, FadeInView, PopIn } from '@/components/motion';
import { Notice } from '@/components/Notice';
import { isProfileGate, ProfileGateNotice } from '@/components/ProfileGate';
import { RotatingBanner } from '@/components/RotatingBanner';
import { Screen } from '@/components/Screen';
import { StateView } from '@/components/StateView';
import { StructuredText } from '@/components/StructuredText';
import { VoiceFill, type FillField } from '@/components/VoiceFill';
import { YouTubeEmbed } from '@/components/YouTubeEmbed';
import { t } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { formatNumber } from '@/lib/format';
import { iconFor } from '@/lib/icons';
import { openLink } from '@/lib/openLink';
import { ServiceProgramCard } from '@/components/ServiceProgramCard';
import { composeRequest, openWhatsApp } from '@/lib/whatsapp';
import { themedStyles } from '@/theme/styles';
import { colors, fonts, radii, shadows, spacing, typography } from '@/theme/tokens';

/** One service: what it is, what it costs, and the action (in-app payment, WhatsApp handover, web form, advisor, HQ, Projects Bank). */
export default function ServiceScreen() {
  const { key, answers: answersParam, option: optionParam } = useLocalSearchParams<{ key: string; answers?: string; option?: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { status, me } = useAuth();
  const { data, isLoading, error, refetch } = useService(key);
  // A retry from the payment screen brings the previous answers back through the `answers` param.
  const [answers, setAnswers] = useState<Record<string, string>>(() => parseAnswers(answersParam));
  // M359: the priced choice of a paid service (Pitch Deck: one language, or Arabic + English); none picked = the first.
  // A retry from the payment screen brings the paid-for choice back through the `option` param.
  const [optionKey, setOptionKey] = useState<string | null>(optionParam ?? null);
  // M268: the choices ticked on a programme's showcase; they arrive ticked in its form.
  const [picked, setPicked] = useState<string[]>([]);
  const [handedOver, setHandedOver] = useState(false);
  // A second tap while WhatsApp is still opening must not report the same request to the management twice.
  const handingOver = useRef(false);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [payGated, setPayGated] = useState(false);
  // M176 (owner): the month's code (NOVDEAL…) rides along with the payment; a top button jumps to the order card.
  const deal = useMonthlyDeal();
  const scrollRef = useRef<ScrollView>(null);
  const [actionY, setActionY] = useState(0);
  const openAdvisor = useAskAdvisor();
  const advisorContext = data ? ({ type: 'service', id: data.service.key, title: data.service.title } as const) : null;
  useAdvisorScreen(advisorContext);

  if (!data) {
    // A service key that no longer exists (an old link or notification): say so and lead to the list, a retry would only fail again.
    if (error instanceof ApiError && error.status === 404) {
      return (
        <Screen>
          <StateView empty emptyText={t('errors.code.not_found')} />
          <AppButton label={t('nav.services')} variant="outline" icon="grid-outline" onPress={() => router.replace('/services')} />
        </Screen>
      );
    }
    return (
      <Screen>
        <StateView loading={isLoading} error={error} onRetry={() => void refetch()} />
      </Screen>
    );
  }

  const { service, lockedText } = data;
  const askAdvisor = (prompt?: string) => openAdvisor({ type: 'service', id: service.key, title: service.title }, prompt);

  // M359: the choice in hand decides every price on the page — the header, the saving, the month's deal and the charge.
  const options = service.action?.type === 'paymob' ? (service.action.options ?? []) : [];
  const option = options.find((entry) => entry.key === optionKey) ?? options[0] ?? null;
  const price = option ? option.price : service.price;
  const savingsSar = option ? option.savingsSar : service.savingsSar;
  const priceText = option ? amountLabel({ amount: option.amount, currency: option.price.currency }) : service.priceLabel;
  const memberText = option
    ? option.memberAmount !== null
      ? t('service.optionMember', { amount: amountLabel({ amount: option.memberAmount, currency: option.price.currency }) })
      : null
    : service.memberLabel;

  // Owner (2026-10-25): a non-member on a service with a member cut hears the 50% pitch — an
  // in-sight card always, plus the rotating popup for the signed-in non-payer. Subscribe = in-app store only.
  const memberPerk = Boolean(service.savingsSar || service.memberLabel);
  const showUpsell = Boolean(data.upsell && !data.isMember && !service.locked && memberPerk);

  const handOver = async (action: Extract<ServiceAction, { type: 'whatsapp' }>) => {
    if (handingOver.current) return;
    // M241: the request's details are required here as they are before a payment — the first empty one is named.
    const missing = action.fields.find((field) => !(answers[field.key] ?? '').trim());
    if (missing) {
      setPayGated(false);
      setPayError(t('form.missing', { field: missing.label }));
      return;
    }
    setPayError(null);
    handingOver.current = true;
    try {
      // The management hears about the request right away, even if WhatsApp is closed without sending.
      reportServiceRequest(service.key, answers);
      const lines = action.fields.map((field) => ({ label: field.label, value: answers[field.key] ?? '' }));
      const text = composeRequest(action.message, lines, me ? { name: me.name, phone: me.phone } : null);
      setHandedOver(await openWhatsApp(action.phone, text));
    } catch {
      // WhatsApp could not be opened: the button stays, the member may try again.
      setHandedOver(false);
    } finally {
      handingOver.current = false;
    }
  };

  // The server creates the gateway intention; the checkout opens in the in-app browser; the status is polled from the server.
  const pay = async () => {
    if (paying) return;
    const action = service.action;
    if (action?.type === 'paymob') {
      const missing = action.fields.find((field) => !(answers[field.key] ?? '').trim());
      if (missing) {
        setPayError(t('service.missingField', { field: missing.label }));
        return;
      }
    }
    setPaying(true);
    setPayError(null);
    setPayGated(false);
    try {
      // M128 (owner): the discount-code box left the pay card («مش فاهم ايه قيمتها») — no code rides along.
      // M176: the month's automatic code is applied by the server — the member types nothing.
      // M359: the chosen option rides along; the server charges that option's price (never an amount from here).
      const { payment } = await paymentsApi.start(service.key, answers, deal?.code, option?.key);
      void queryClient.invalidateQueries({ queryKey: ['payments'] });
      // M111: the checkout renders EMBEDDED inside the app («الدفع جوا نفس الصفحة», owner).
      // M107: a 100% code settles on the spot — straight to the confirmation, no checkout.
      if (payment.status === 'created' && payment.checkoutUrl) {
        router.navigate({ pathname: '/checkout/[id]', params: { id: payment.id } });
      } else {
        router.navigate({ pathname: '/payment/[id]', params: { id: payment.id } });
      }
    } catch (cause) {
      setPayError(errorMessage(cause));
      setPayGated(isProfileGate(cause));
    } finally {
      setPaying(false);
    }
  };

  const ordering = !service.locked && (service.action?.type === 'paymob' || service.action?.type === 'whatsapp' || service.action?.type === 'form');
  const toAction = () => scrollRef.current?.scrollTo({ y: Math.max(0, actionY - 16), animated: true });

  return (
    <Screen scrollRef={scrollRef}>
      {/* M130 (owner): a service with its own film opens on the film — the photo banner steps aside.
          M81 + M105 otherwise: the owner's photos of this service lead the page — several rotate on their own. */}
      {service.videoUrl ? (
        <FadeInView delay={entranceDelay(0)}>
          <YouTubeEmbed url={service.videoUrl} title={service.title} />
        </FadeInView>
      ) : service.imageUrls?.length || service.imageUrl ? (
        <FadeInView delay={entranceDelay(0)}>
          {/* M270: a 4:5 poster shows whole, and the set keeps one height so the page under it does not jump. */}
          <RotatingBanner urls={service.imageUrls?.length ? service.imageUrls : [service.imageUrl as string]} accessibilityLabel={service.title} steady maxHeight={470} />
        </FadeInView>
      ) : null}
      <FadeInView delay={entranceDelay(0)}>
        <View style={styles.header}>
          <PopIn>
            <View style={styles.iconBox}>
              <Ionicons name={iconFor(service.icon)} size={28} color={colors.gold} />
            </View>
          </PopIn>
          <View style={styles.headerText}>
            <Text style={styles.title}>{service.title}</Text>
            {priceText || memberText ? (
              <View style={styles.labels}>
                {/* M182e: the struck list price reads first, the real price after it. */}
                {service.priceWasLabel ? <SarText style={styles.wasPrice}>{service.priceWasLabel}</SarText> : null}
                {priceText ? <SarText style={styles.price}>{priceText}</SarText> : null}
                {memberText ? <SarText style={styles.member}>{memberText}</SarText> : null}
              </View>
            ) : null}
            {/* M109b «وفّر … ريال بعضويتك»: the membership saving, loud under the price. */}
            {savingsSar ? (
              <View style={styles.savingsPill}>
                <Ionicons name="sparkles" size={13} color={colors.goldInk} />
                <SarText style={styles.savingsText}>
                  {t('service.save', { amount: formatNumber(savingsSar) })}
                </SarText>
              </View>
            ) : null}
          </View>
        </View>
      </FadeInView>
      {/* M176 (owner): the first CTA right under the title — straight to the order card. */}
      {ordering ? (
        <FadeInView delay={entranceDelay(1)}>
          <AppButton label={t('deal.ctaOrder')} icon="flash-outline" onPress={toAction} />
        </FadeInView>
      ) : null}
      <FadeInView delay={entranceDelay(1)}>
        <ClampText style={styles.summary} text={service.summary} />
      </FadeInView>
      {/* M176 (owner: «بعض الأماكن الكلام Bulk»): the description as tidy blocks — sub-headings, fact rows, bullets. */}
      {/* M268 (owner: «وضح اوي قوة برنامج شركاء النجاح… بشكل مميز جدا»): a programme reads as its showcase — the
          strengths, the stores line and the choices — and the plain description stays for the builds without it. */}
      {/* M354 (owner, 2026-12-12): the same line the Projects Bank opens with, on the programme that feeds it. */}
      {service.key === 'success-partners' ? <Notice text={t('projects.saudiNote')} /> : null}
      {service.program ? (
        <FadeInView delay={entranceDelay(2)}>
          <ServiceProgramCard
            program={service.program}
            picked={picked}
            onToggle={(choice) => setPicked((current) => (current.includes(choice) ? current.filter((entry) => entry !== choice) : [...current, choice]))}
          />
        </FadeInView>
      ) : service.detail ? (
        <FadeInView delay={entranceDelay(2)}>
          <StructuredText text={service.detail} />
        </FadeInView>
      ) : null}

      {showUpsell && data.upsell ? <UpsellCard upsell={data.upsell} /> : null}

      {service.locked || !service.action ? (
        // LockedNotice animates its own entrance; wrapping it again double-animates.
        <LockedNotice text={lockedText} guest={status !== 'signedIn'} />
      ) : (
        <View onLayout={(layout) => setActionY(layout.nativeEvent.layout.y)}>
        <FadeInView delay={entranceDelay(3)} style={styles.actionArea}>
          {/* M359: the month's deal is for non-members only — the server sends none to a member, and the badge follows the choice in hand. */}
          {service.action.type === 'paymob' && price && price.amount > 0 ? (
            <MonthlyDealBadge amount={price.amount} currency={price.currency} />
          ) : null}
          <ActionPanel
            action={service.action}
            price={price}
            optionKey={option?.key ?? null}
            onOption={setOptionKey}
            signedIn={status === 'signedIn'}
            paying={paying}
            answers={answers}
            onAnswer={(field, value) => setAnswers((current) => ({ ...current, [field]: value }))}
            onWhatsApp={(action) => void handOver(action)}
            onPay={() => void pay()}
            onLogin={() => router.push('/auth/login')}
            onAdvisor={askAdvisor}
            onHq={() => router.push('/hq')}
            onProjects={() => router.push('/projects')}
            onForm={(formKey) => router.push({ pathname: '/form/[key]', params: picked.length ? { key: formKey, ticks: picked.join(',') } : { key: formKey } })}
            onRoute={(path) => router.push(path as Href)}
          />
        </FadeInView>
        </View>
      )}
      {payError ? (
        <FadeInView offset={8}>
          {/* M109i: the complete-profile refusal comes with its own door to the editor. */}
          {payGated ? <ProfileGateNotice text={payError} /> : <Notice tone="warning" text={payError} support />}
        </FadeInView>
      ) : null}
      {handedOver ? (
        <FadeInView offset={8}>
          <Notice tone="info" text={t('service.handedOver')} />
        </FadeInView>
      ) : null}

      {service.infoUrl ? (
        <FadeInView delay={entranceDelay(4)}>
          <AppButton label={t('service.infoOnSite')} variant="outline" icon="open-outline" onPress={() => void openLink(service.infoUrl ?? '')} />
        </FadeInView>
      ) : null}

    </Screen>
  );
}

type ActionPanelProps = {
  action: ServiceAction;
  price: Service['price'];
  /** M359: the priced choice in hand, and the tap that changes it. */
  optionKey: string | null;
  onOption: (key: string) => void;
  signedIn: boolean;
  paying: boolean;
  answers: Record<string, string>;
  onAnswer: (field: string, value: string) => void;
  onWhatsApp: (action: Extract<ServiceAction, { type: 'whatsapp' }>) => void;
  onPay: () => void;
  onLogin: () => void;
  onAdvisor: (prompt?: string) => void;
  onHq: () => void;
  onProjects: () => void;
  onForm: (formKey: string) => void;
  onRoute: (path: string) => void;
};

function ActionPanel({ action, price, optionKey, onOption, signedIn, paying, answers, onAnswer, onWhatsApp, onPay, onLogin, onAdvisor, onHq, onProjects, onForm, onRoute }: ActionPanelProps) {
  switch (action.type) {
    // M85 (owner): the request forms sit on PAPER — ivory sheet, ink text, the eye rests.
    case 'whatsapp':
      return (
        <PaperCard pinned>
          {action.fields.length ? <Text style={styles.paperTitle}>{t('service.requestDetails')}</Text> : null}
          {action.fields.length ? (
            <VoiceFill
              fields={action.fields.map((field): FillField => ({ key: field.key, label: field.label, type: field.options?.length ? 'select' : 'text', options: field.options, required: true }))}
              values={answers}
              onFill={(values) => Object.entries(values).forEach(([field, value]) => onAnswer(field, value))}
            />
          ) : null}
          {action.fields.map((field) => (
            <FieldInput key={field.key} field={field} value={answers[field.key] ?? ''} onChange={(value) => onAnswer(field.key, value)} />
          ))}
          <AppButton label={t('service.sendWhatsApp')} icon="logo-whatsapp" onPress={() => onWhatsApp(action)} />
        </PaperCard>
      );
    case 'paymob':
      return (
        <PaperCard pinned>
          {/* M359 (owner, 2026-12-12): a service with priced choices asks for the choice first — each with its own price. */}
          {action.options?.length ? (
            <View style={styles.options} accessibilityRole="radiogroup">
              {action.optionsTitle ? <Text style={styles.paperTitle}>{action.optionsTitle}</Text> : null}
              {action.options.map((entry) => (
                <OptionRow key={entry.key} option={entry} selected={entry.key === optionKey} onPress={() => onOption(entry.key)} />
              ))}
            </View>
          ) : null}
          {action.fields.length ? <Text style={styles.paperTitle}>{t('service.requestDetails')}</Text> : null}
          {action.fields.length ? (
            <VoiceFill
              fields={action.fields.map((field): FillField => ({ key: field.key, label: field.label, type: field.options?.length ? 'select' : 'text', options: field.options, required: true }))}
              values={answers}
              onFill={(values) => Object.entries(values).forEach(([field, value]) => onAnswer(field, value))}
            />
          ) : null}
          {action.fields.map((field) => (
            <FieldInput key={field.key} field={field} value={answers[field.key] ?? ''} onChange={(value) => onAnswer(field.key, value)} />
          ))}
          {price ? (
            <View style={styles.priceRow}>
              <Text style={styles.paperPriceLabel}>{t('service.amount')}</Text>
              <SarText style={styles.paperPriceValue}>{amountLabel(price)}</SarText>
              {price.memberPrice ? <Text style={styles.paperPriceNote}>{t('service.memberPrice')}</Text> : null}
            </View>
          ) : null}
          {/* M128 (owner): the M107 discount-code box left this card — one price, one button. */}
          {!signedIn ? (
            <>
              <Text style={styles.paperPayHint}>{t('service.signInToPay')}</Text>
              <AppButton label={t('service.signInButton')} icon="log-in-outline" onPress={onLogin} />
            </>
          ) : (
            <AppButton label={t('service.payNow')} icon="card-outline" loading={paying} onPress={onPay} />
          )}
          <Text style={styles.paperPayHint}>{t('service.payHint')}</Text>
        </PaperCard>
      );
    case 'link':
      return <AppButton label={action.label} icon="open-outline" onPress={() => void openLink(action.url)} />;
    case 'form':
      return <AppButton label={action.label} icon="create-outline" onPress={() => onForm(action.formKey)} />;
    case 'route':
      return <AppButton label={action.label} icon="create-outline" onPress={() => onRoute(action.path)} />;
    case 'advisor':
      return <AppButton label={t('advisor.ask')} icon="sparkles-outline" onPress={() => onAdvisor(action.prompt)} />;
    case 'hq':
      return <AppButton label={t('service.bookHq')} icon="business-outline" onPress={onHq} />;
    case 'projects':
      return <AppButton label={t('service.openProjects')} icon="briefcase-outline" onPress={onProjects} />;
    default:
      return null;
  }
}

/**
 * M359: one priced choice on the paper sheet — its name, what its price covers, and the price THIS account pays. A
 * member reads his member price with the list price struck beside it; a non-member reads the list price and, under
 * it, what the annual membership would make it.
 */
function OptionRow({ option, selected, onPress }: { option: ServiceOption; selected: boolean; onPress: () => void }) {
  const currency = option.price.currency;
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ selected }} style={[styles.option, selected && styles.optionSelected]}>
      <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} size={22} color={selected ? colors.paperGold : colors.paperFaint} />
      <View style={styles.optionBody}>
        <Text style={styles.optionLabel}>{option.label}</Text>
        {option.note ? <Text style={styles.optionNote}>{option.note}</Text> : null}
        <View style={styles.priceRow}>
          <SarText style={styles.optionPrice}>{amountLabel(option.price)}</SarText>
          {option.price.memberPrice && option.amount > option.price.amount ? <SarText style={styles.optionWas}>{amountLabel({ amount: option.amount, currency })}</SarText> : null}
          {option.price.memberPrice ? <Text style={styles.paperPriceNote}>{t('service.memberPrice')}</Text> : null}
        </View>
        {!option.price.memberPrice && option.memberAmount !== null ? (
          <SarText style={styles.optionMember}>{t('service.optionMember', { amount: amountLabel({ amount: option.memberAmount, currency }) })}</SarText>
        ) : null}
      </View>
    </Pressable>
  );
}

function parseAnswers(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch {
    return {};
  }
}

function FieldInput({ field, value, onChange }: { field: ServiceField; value: string; onChange: (value: string) => void }) {
  const paper = usePaper();
  if (field.options?.length) {
    return (
      <View style={styles.field}>
        <Text style={[styles.fieldLabel, paper && styles.paperFieldLabel]}>
          {field.label}
          <RequiredMark />
        </Text>
        <View style={styles.chips}>
          {field.options.map((option) => (
            <Chip key={option} label={option} selected={value === option} dimmed={Boolean(value)} onPress={() => onChange(value === option ? '' : option)} />
          ))}
        </View>
      </View>
    );
  }
  // M241: every detail of a service request is required (checked before the payment and before WhatsApp).
  return <FormField label={field.label} required value={value} onChangeText={onChange} placeholder={field.placeholder} />;
}

const styles = themedStyles(() => ({
  actionArea: { gap: spacing.md },
  // M81: the service's real photo, big on top.
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  iconBox: {
    width: 60,
    height: 60,
    borderRadius: radii.lg,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.goldSoft,
    borderWidth: 1,
    borderColor: colors.borderGold,
    boxShadow: shadows.glowGoldFaint,
  },
  headerText: { flex: 1, gap: 4 },
  title: { ...typography.title, color: colors.gold, textAlign: textStart },
  labels: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  // M109b: the gold savings pill under the price labels.
  // M241 (emulator, 200% font): never wider than the column it sits in — a long sentence or a large system
  // font wraps inside it instead of running off the screen. The 16 pt radius is the same full pill on one
  // line (24 pt tall) and keeps the wrapped lines inside the gold.
  savingsPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    maxWidth: '100%',
    gap: 4,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: radii.lg,
    backgroundColor: colors.gold,
    boxShadow: shadows.glowGoldFaint,
  },
  savingsText: { fontFamily: fonts.bold, fontSize: 12, lineHeight: 18, color: colors.goldInk, flexShrink: 1, textAlign: textStart },
  price: { fontFamily: fonts.medium, fontSize: 13, lineHeight: 20, color: colors.textPrimary },
  // M182e: the pre-support list price, struck.
  wasPrice: { fontFamily: fonts.medium, fontSize: 13, lineHeight: 20, color: colors.textMuted, textDecorationLine: 'line-through' },
  member: { fontFamily: fonts.medium, fontSize: 13, lineHeight: 20, color: colors.goldLightText },
  summary: { ...typography.body, color: colors.textPrimary, textAlign: textStart },
  paragraph: { ...typography.body, color: colors.textSecondary, textAlign: textStart },
  panel: {
    gap: spacing.md,
    padding: spacing.md,
  },
  panelTitle: { ...typography.subtitle, color: colors.gold, textAlign: textStart },
  field: { gap: spacing.xs },
  fieldLabel: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm, flexWrap: 'wrap' },
  priceLabel: { ...typography.caption, color: colors.textSecondary },
  priceValue: { fontFamily: fonts.bold, fontSize: 22, lineHeight: 32, color: colors.gold },
  priceNote: { ...typography.caption, color: colors.goldLightText },
  payHint: { ...typography.caption, color: colors.textMuted, textAlign: textStart },
  // M85: the same texts, in ink on the paper sheet.
  paperTitle: { ...typography.subtitle, color: colors.paperGold, textAlign: textStart },
  paperFieldLabel: { color: colors.paperInkSoft },
  paperPriceLabel: { ...typography.caption, color: colors.paperInkSoft },
  paperPriceValue: { fontFamily: fonts.bold, fontSize: 22, lineHeight: 32, color: colors.paperGold },
  paperPriceNote: { ...typography.caption, color: colors.paperGold },
  paperPayHint: { ...typography.caption, color: colors.paperMuted, textAlign: textStart },
  // M359: the priced choices — white cards on the cream sheet, the chosen one framed in gold.
  options: { gap: spacing.sm },
  option: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.paperBorder,
    backgroundColor: colors.paperCard,
  },
  optionSelected: { borderColor: colors.paperGold, borderWidth: 2, padding: spacing.md - 1 },
  optionBody: { flex: 1, gap: 2 },
  optionLabel: { fontFamily: fonts.bold, fontSize: 16, lineHeight: 26, color: colors.paperInk, textAlign: textStart },
  optionNote: { ...typography.caption, color: colors.paperInkSoft, textAlign: textStart },
  optionPrice: { fontFamily: fonts.bold, fontSize: 18, lineHeight: 28, color: colors.paperGold },
  optionWas: { ...typography.caption, color: colors.paperMuted, textDecorationLine: 'line-through' },
  optionMember: { ...typography.caption, color: colors.paperInkSoft, textAlign: textStart },
}));
