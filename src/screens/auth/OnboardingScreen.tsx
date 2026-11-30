import React, { useMemo, useState } from 'react';
import {
  View,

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
import { updateUserProfile, getUserProfile } from '../../services/authService';
import { getErrorMessage } from '../../services/errorHandler';
import { useAuthStore } from '../../store/useAuthStore';
import { COUNTRIES, Country } from '../../data/countries';
import { useCountryName } from '../../utils/countryName';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../hooks/useTheme';
import { ColorPalette } from '../../theme/colors';
import { Typography } from '../../theme/typography';

export default function OnboardingScreen() {
  const { t, i18n } = useTranslation();
  const cName = useCountryName();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = makeStyles(colors, insets.top);
  const { setProfile } = useAuthStore();
  const [nationality, setNationality] = useState<Country | null>(null);
  const [location, setLocation] = useState<Country | null>(null);
  const [modalType, setModalType] = useState<'nationality' | 'location' | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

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
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    setLoading(true);
    try {
      const updated = {
        nationality: nationality.name,
        countryCode: nationality.code,
        location: location.name,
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
    <View style={styles.container}>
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
    </View>
  );
}

function makeStyles(c: ColorPalette, topInset: number) {
  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: c.background,
      paddingHorizontal: 24,
      paddingTop: topInset + 24,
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
