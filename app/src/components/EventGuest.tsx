import { useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { Alert, Text, View } from 'react-native';

import { useAgendaGuest, type AgendaEvent } from '@/api/agenda';
import { AppButton } from '@/components/AppButton';
import { FormField } from '@/components/FormField';
import { Notice } from '@/components/Notice';
import { t, type StringKey } from '@/i18n';
import { textStart } from '@/i18n/direction';
import { themedStyles } from '@/theme/styles';
import { colors, spacing, typography } from '@/theme/tokens';

const STATE_TEXT: Partial<Record<NonNullable<NonNullable<AgendaEvent['guest']>['mine']>['state'], StringKey>> = {
  pending: 'agenda.guestPending',
  waiting: 'agenda.guestWaiting',
  approved: 'agenda.guestApproved',
  declined: 'agenda.guestDeclined',
};

/**
 * M301 «دعوة ضيف مع العضو»: under the member's own confirmed in-person booking. One button opens a two-field form
 * (the explanation only on a tap); after that the block shows where the request stands, and the guest ticket once
 * the club management approved and a seat is his.
 */
export function EventGuest({ event }: { event: AgendaEvent }) {
  const router = useRouter();
  const guest = useAgendaGuest();
  const [open, setOpen] = useState(false);
  const [howOpen, setHowOpen] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const view = event.guest;
  if (!view || (!view.canInvite && !view.mine)) return null;
  const mine = view.mine;

  const invite = () => {
    if (guest.isPending) return;
    setError(null);
    guest.mutate(
      { eventId: event.id, action: 'invite', name: name.trim(), phone: phone.trim() },
      {
        onSuccess: () => {
          setSent(true);
          setOpen(false);
          setName('');
          setPhone('');
        },
        onError: (cause) => setError(cause.message),
      },
    );
  };

  const withdraw = () =>
    Alert.alert(t('agenda.guestWithdrawConfirm'), undefined, [
      { text: t('common.close'), style: 'cancel' },
      {
        text: t('agenda.guestWithdraw'),
        style: 'destructive',
        onPress: () => {
          setError(null);
          setSent(false);
          guest.mutate({ eventId: event.id, action: 'withdraw' }, { onError: (cause) => setError(cause.message) });
        },
      },
    ]);

  if (mine) {
    const text = STATE_TEXT[mine.state];
    const standing = mine.state === 'pending' || mine.state === 'waiting' || mine.state === 'approved';
    return (
      <View style={styles.block}>
        {sent && mine.state === 'pending' ? <Notice tone="success" text={t('agenda.guestSent')} /> : null}
        {text ? <Notice tone={mine.state === 'approved' ? 'success' : mine.state === 'declined' ? 'warning' : 'info'} text={t(text, { name: mine.name })} /> : null}
        {mine.state === 'approved' ? (
          <AppButton label={t('agenda.guestTicket')} icon="qr-code-outline" variant="outline" onPress={() => router.push({ pathname: '/agenda/ticket/[id]', params: { id: event.id, guest: '1' } } as Href)} />
        ) : null}
        {error ? <Notice tone="warning" text={error} support /> : null}
        {standing && !event.past ? <AppButton label={t('agenda.guestWithdraw')} icon="person-remove-outline" variant="ghost" loading={guest.isPending} onPress={withdraw} /> : null}
      </View>
    );
  }

  return (
    <View style={styles.block}>
      {!open ? (
        <AppButton label={t('agenda.guestInvite')} icon="person-add-outline" variant="outline" onPress={() => setOpen(true)} />
      ) : (
        <>
          <FormField label={t('agenda.guestName')} hint={t('agenda.guestNameHint')} value={name} onChangeText={setName} maxLength={80} autoCapitalize="words" required />
          <FormField label={t('agenda.guestPhone')} hint={t('agenda.guestPhoneHint')} value={phone} onChangeText={setPhone} maxLength={24} keyboardType="phone-pad" latin required />
          {error ? <Notice tone="warning" text={error} support /> : null}
          <AppButton label={t('agenda.guestSend')} icon="send-outline" loading={guest.isPending} disabled={name.trim().length < 3 || phone.trim().length < 8} onPress={invite} />
          <AppButton label={t('agenda.guestHow')} icon={howOpen ? 'chevron-up-outline' : 'help-circle-outline'} variant="ghost" onPress={() => setHowOpen((shown) => !shown)} />
          {howOpen ? <Text style={styles.how}>{t('agenda.guestHowText')}</Text> : null}
        </>
      )}
    </View>
  );
}

const styles = themedStyles(() => ({
  block: { gap: spacing.md },
  how: { ...typography.caption, color: colors.textSecondary, textAlign: textStart },
}));
