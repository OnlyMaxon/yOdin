import React, { useMemo, useState } from 'react';
import {
  View,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  FlatList,

  Modal,
} from 'react-native';
import TextInput from '../../components/AppTextInput';
import Text from '../../components/AppText';
import { useTranslation } from 'react-i18next';
import { auth } from '../../services/firebase';
import { updateUserProfile, getUserProfile, saveStudentInfo } from '../../services/authService';
import { getErrorMessage } from '../../services/errorHandler';
import { useAuthStore } from '../../store/useAuthStore';
import { COUNTRIES, Country } from '../../data/countries';
import { useCountryName } from '../../utils/countryName';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../hooks/useTheme';
import { ColorPalette } from '../../theme/colors';
import { Typography } from '../../theme/typography';

// Mailbox providers that are somebody's personal mail, never a university's.
//
// A blocklist rather than a list of academic domains, because that list cannot
// be written: academic addresses run from .edu through .ac.uk to .edu.az and
// whatever each country chose, and a whitelist would be wrong by next term. The
// question here is only "could this plausibly be an institution?", and for that
// naming the twenty mailboxes everyone uses is both short and stable.
//
// `privaterelay.appleid.com` is what Apple hands over when somebody hides their
// address at sign-in. It is a forwarding alias, so it is never what belongs in
// this field.
const CONSUMER_MAIL = new Set([
  'gmail.com', 'googlemail.com',
  'outlook.com', 'outlook.co.uk', 'hotmail.com', 'hotmail.co.uk', 'live.com', 'msn.com',
  'yahoo.com', 'yahoo.co.uk', 'ymail.com',
  'icloud.com', 'me.com', 'mac.com', 'privaterelay.appleid.com',
  'aol.com', 'gmx.com', 'gmx.de', 'gmx.net', 'web.de',
  'proton.me', 'protonmail.com', 'pm.me', 'tutanota.com',
  'mail.com', 'zoho.com', 'fastmail.com',
  'mail.ru', 'bk.ru', 'inbox.ru', 'list.ru', 'internet.ru',
  'yandex.ru', 'yandex.com', 'ya.ru', 'rambler.ru',
  'qq.com', '163.com', '126.com', 'sina.com', 'foxmail.com',
  'naver.com', 'hanmail.net', 'daum.net',
  'wp.pl', 'o2.pl', 'onet.pl', 'interia.pl', 'op.pl',
]);

// The address somebody signed in with, but only when it could be a university
// one. A student who came in through Microsoft signed in with their *university*
// account — that is the whole reason the university offers it — so the address
// is already in hand and retyping it is pointless. Somebody who signed up with
// a personal address gets an empty field instead of a prefilled wrong answer:
// a prefill is a default, and most people accept a default without reading it,
// so a wrong one would quietly fill the collection with personal mailboxes.
//
// Decided on the domain rather than on which provider signed them in, because
// the provider does not settle it either way: a personal Microsoft account is
// @outlook.com, and an email-and-password signup with a university address is
// exactly as institutional as the Microsoft one.
function prefillUniversityEmail(email: string | null | undefined): string {
  if (!email) return '';
  const at = email.lastIndexOf('@');
  if (at < 1 || at === email.length - 1) return '';
  return CONSUMER_MAIL.has(email.slice(at + 1).toLowerCase()) ? '' : email;
}

export default function OnboardingScreen() {
  const { t, i18n } = useTranslation();
  const cName = useCountryName();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(colors, insets.top), [colors, insets.top]);
  const setProfile = useAuthStore((s) => s.setProfile);
  const [nationality, setNationality] = useState<Country | null>(null);
  const [location, setLocation] = useState<Country | null>(null);
  const [modalType, setModalType] = useState<'nationality' | 'location' | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // `null` until answered, so "not a student" is a stated answer rather than
  // the absence of one — the same reason nationality and location have no
  // default. Nothing here is verified; see saveStudentInfo.
  const [isStudent, setIsStudent] = useState<boolean | null>(null);
  // Computed once, on the render that mounts the screen: the signed-in address
  // cannot change underneath an onboarding that has not finished yet, and a
  // later recompute would undo whatever the user typed over it.
  const [universityEmail, setUniversityEmail] = useState(
    () => prefillUniversityEmail(auth.currentUser?.email),
  );
  const [studentId, setStudentId] = useState('');

  // `label` is for the eye only — `c.name` remains the value saved to the
  // profile and matched by every filter. Search accepts either spelling, and
  // the list is ordered by the label so it reads alphabetically in whatever
  // language is on screen.
  //
  // Memoised because it is 242 countries through map + filter + a locale-aware
  // sort, and without it that ran on every render — including each keystroke in
  // a field whose own state change causes the render.
  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return COUNTRIES
      .map((c) => ({ ...c, label: cName(c.code, c.name) }))
      .filter((c) => c.label.toLowerCase().includes(q) || c.name.toLowerCase().includes(q))
      .sort((a, b) => a.label.localeCompare(b.label, i18n.language));
  }, [search, cName, i18n.language]);

  function openModal(type: 'nationality' | 'location') {
    setSearch('');
    setModalType(type);
  }

  function selectCountry(country: Country) {
    if (modalType === 'nationality') setNationality(country);
    else setLocation(country);
    setModalType(null);
  }

  async function handleFinish() {
    if (!nationality || !location) {
      setError(t('errors.selectNationalityAndLocation'));
      return;
    }
    if (isStudent === null) {
      setError(t('errors.answerStudentQuestion'));
      return;
    }
    const uniEmail = universityEmail.trim();
    const sid = studentId.trim();
    if (isStudent) {
      if (!uniEmail || !sid) {
        setError(t('errors.fillStudentDetails'));
        return;
      }
      // Shape only. The address is never written to, so this catches a typo
      // and nothing more — a university domain cannot be checked against a
      // list, since academic addresses run from .edu through .ac.uk to
      // .edu.az and anything a country chose.
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(uniEmail)) {
        setError(t('errors.invalidEmail'));
        return;
      }
    }
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    setLoading(true);
    try {
      // Student details first, profile second, because `nationality` landing on
      // the profile is what lets the app in: routeForUser reads it on the next
      // launch regardless of whether this function got any further. Written in
      // the other order, a failure here would leave somebody inside the app
      // flagged as a student with nothing behind the flag.
      if (isStudent) await saveStudentInfo(uid, { universityEmail: uniEmail, studentId: sid });
      const updated = {
        nationality: nationality.name,
        countryCode: nationality.code,
        location: location.name,
        isStudent,
      };
      await updateUserProfile(uid, updated);
      const fullProfile = await getUserProfile(uid);
      setProfile(fullProfile);
    } catch (e) {
      setError(getErrorMessage(e, t));
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {/* Scrollable because the student fields land below the fold on a
            small screen once the keyboard is up. */}
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <Text style={styles.title}>{t('auth.onboardingTitle')}</Text>
          <Text style={styles.subtitle}>{t('auth.onboardingSubtitle')}</Text>

          <Text style={styles.label}>{t('auth.nationality')}</Text>
          <TouchableOpacity style={styles.pickerBtn} onPress={() => openModal('nationality')}>
            {nationality
              ? <Text style={styles.pickerValue}>{nationality.flag}  {cName(nationality.code, nationality.name)}</Text>
              : <Text style={styles.pickerPlaceholder}>{t('auth.selectNationality')}</Text>
            }
          </TouchableOpacity>

          <Text style={styles.label}>{t('auth.location')}</Text>
          <TouchableOpacity style={styles.pickerBtn} onPress={() => openModal('location')}>
            {location
              ? <Text style={styles.pickerValue}>{location.flag}  {cName(location.code, location.name)}</Text>
              : <Text style={styles.pickerPlaceholder}>{t('auth.selectLocation')}</Text>
            }
          </TouchableOpacity>

          <Text style={styles.label}>{t('auth.studentQuestion')}</Text>
          <View style={styles.segment}>
            {([true, false] as const).map((value) => {
              const active = isStudent === value;
              return (
                <TouchableOpacity
                  key={String(value)}
                  style={[styles.segmentBtn, active && styles.segmentBtnActive]}
                  onPress={() => setIsStudent(value)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                >
                  <Text style={[styles.segmentText, active && styles.segmentTextActive]}>
                    {value ? t('auth.student') : t('auth.notStudent')}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {isStudent ? (
            <>
              <Text style={styles.label}>{t('auth.universityEmail')}</Text>
              <TextInput
                style={styles.input}
                placeholder={t('auth.universityEmailHint')}
                placeholderTextColor={colors.textSecondary}
                value={universityEmail}
                onChangeText={setUniversityEmail}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                // The same 320-character bound firestore.rules enforces, so an
                // over-long address is stopped here instead of failing the
                // save with a message that cannot explain itself.
                maxLength={320}
              />

              <Text style={styles.label}>{t('auth.studentId')}</Text>
              <TextInput
                style={styles.input}
                placeholder={t('auth.studentIdHint')}
                placeholderTextColor={colors.textSecondary}
                value={studentId}
                onChangeText={setStudentId}
                // Stored verbatim, so nothing here nudges the case: student
                // numbers run from plain digits to mixed alphanumerics, and
                // shifting the keyboard into caps guesses at which.
                autoCapitalize="none"
                autoCorrect={false}
                // The same 64-character bound firestore.rules enforces, so an
                // over-long id is prevented rather than rejected on save.
                maxLength={64}
              />
            </>
          ) : null}

          {error ? <Text style={styles.error}>{error}</Text> : null}

          <TouchableOpacity
            style={[styles.btn, loading && styles.btnDisabled]}
            onPress={handleFinish}
            disabled={loading}
          >
            {loading
              ? <ActivityIndicator color="#fff" />
              : <Text style={styles.btnText}>{t('auth.finish')}</Text>
            }
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>

      <Modal visible={modalType !== null} animationType="slide" presentationStyle="pageSheet" statusBarTranslucent navigationBarTranslucent>
        <View style={styles.modal}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>
              {modalType === 'nationality' ? t('auth.selectNationalityTitle') : t('auth.selectLocationTitle')}
            </Text>
            <TouchableOpacity onPress={() => setModalType(null)}>
              <Text style={styles.modalClose}>✕</Text>
            </TouchableOpacity>
          </View>
          <TextInput
            style={styles.search}
            placeholder={t('auth.search')}
            placeholderTextColor={colors.textSecondary}
            value={search}
            onChangeText={setSearch}
            autoCorrect={false}
          />
          <FlatList
            data={filtered}
            keyExtractor={(item) => item.code}
            renderItem={({ item }) => (
              <TouchableOpacity style={styles.countryItem} onPress={() => selectCountry(item)}>
                <Text style={styles.countryFlag}>{item.flag}</Text>
                <Text style={styles.countryName}>{item.label}</Text>
              </TouchableOpacity>
            )}
          />
        </View>
      </Modal>
    </>
  );
}

function makeStyles(c: ColorPalette, topInset: number) {
  return StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    container: {
      // flexGrow, not flex: inside a ScrollView's contentContainer `flex: 1`
      // pins the content to the viewport and nothing scrolls.
      flexGrow: 1,
      backgroundColor: c.background,
      paddingHorizontal: 24,
      paddingTop: topInset + 24,
      paddingBottom: 40,
    },
    title: {
      fontSize: Typography.fontSizeXXL,
      fontWeight: Typography.fontWeightBold,
      color: c.textPrimary,
      marginBottom: 8,
    },
    subtitle: {
      fontSize: Typography.fontSizeMD,
      color: c.textSecondary,
      marginBottom: 40,
      lineHeight: 22,
    },
    label: {
      fontSize: Typography.fontSizeSM,
      fontWeight: Typography.fontWeightSemiBold,
      color: c.textSecondary,
      marginBottom: 8,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
    },
    pickerBtn: {
      backgroundColor: c.surface,
      borderWidth: 1.5,
      borderColor: c.border,
      borderRadius: 14,
      paddingHorizontal: 16,
      paddingVertical: 16,
      marginBottom: 24,
    },
    pickerValue: { fontSize: Typography.fontSizeMD, color: c.textPrimary },
    pickerPlaceholder: { fontSize: Typography.fontSizeMD, color: c.textSecondary },
    // Two options side by side, carrying the same selected state as the filter
    // buttons in ForumScreen: primaryLight fill with a primary border.
    segment: { flexDirection: 'row', gap: 12, marginBottom: 24 },
    segmentBtn: {
      flex: 1,
      backgroundColor: c.surface,
      borderWidth: 1.5,
      borderColor: c.border,
      borderRadius: 14,
      paddingVertical: 16,
      alignItems: 'center',
    },
    segmentBtnActive: { borderColor: c.primary, backgroundColor: c.primaryLight },
    segmentText: { fontSize: Typography.fontSizeMD, color: c.textSecondary },
    segmentTextActive: { color: c.primary, fontWeight: Typography.fontWeightSemiBold },
    input: {
      backgroundColor: c.surface,
      borderWidth: 1.5,
      borderColor: c.border,
      borderRadius: 14,
      paddingHorizontal: 16,
      paddingVertical: 16,
      marginBottom: 24,
      fontSize: Typography.fontSizeMD,
      color: c.textPrimary,
    },
    error: { color: c.notification, fontSize: Typography.fontSizeSM, marginBottom: 12 },
    btn: {
      backgroundColor: c.primary,
      borderRadius: 16,
      paddingVertical: 16,
      alignItems: 'center',
      marginTop: 8,
    },
    btnDisabled: { opacity: 0.6 },
    btnText: {
      color: '#fff',
      fontSize: Typography.fontSizeMD,
      fontWeight: Typography.fontWeightSemiBold,
    },
    modal: { flex: 1, backgroundColor: c.background },
    modalHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: 20,
      paddingTop: 20,
      paddingBottom: 12,
    },
    modalTitle: {
      fontSize: Typography.fontSizeLG,
      fontWeight: Typography.fontWeightBold,
      color: c.textPrimary,
    },
    modalClose: { fontSize: 20, color: c.textSecondary, padding: 4 },
    search: {
      marginHorizontal: 16,
      marginBottom: 8,
      backgroundColor: c.surface,
      borderWidth: 1.5,
      borderColor: c.border,
      borderRadius: 12,
      paddingHorizontal: 16,
      paddingVertical: 12,
      fontSize: Typography.fontSizeMD,
      color: c.textPrimary,
    },
    countryItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 20,
      paddingVertical: 14,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    countryFlag: { fontSize: 24, marginRight: 12 },
    countryName: { fontSize: Typography.fontSizeMD, color: c.textPrimary },
  });
}
