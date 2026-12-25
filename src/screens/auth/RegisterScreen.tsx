import React, { useEffect, useState, useMemo } from 'react';
import {
  View,
  Linking,
  TouchableOpacity,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import TextInput from '../../components/AppTextInput';
import Text from '../../components/AppText';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { registerUser, loginUser } from '../../services/authService';
import { signInWithMicrosoft } from '../../services/microsoftAuth';
import * as AppleAuthentication from 'expo-apple-authentication';
import { signInWithApple, isAppleSignInAvailable } from '../../services/appleAuth';
import { useAuthStore } from '../../store/useAuthStore';
import { getErrorMessage } from '../../services/errorHandler';
import { useUsernameCheck } from '../../hooks/useUsernameCheck';
import { isValidUsername } from '../../utils/mentions';
import { TERMS_URL, PRIVACY_URL } from '../../config/links';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../hooks/useTheme';
import { Typography } from '../../theme/typography';

type Mode = 'register' | 'login';

export default function RegisterScreen({ navigation, route }: any) {
  const { t } = useTranslation();
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(insets.top, colors), [insets.top, colors]);
  const [mode, setMode] = useState<Mode>(route?.params?.mode ?? 'register');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  // Separate from `error` because it is not one: a Microsoft sign-in that ends
  // without a result gets an explanation rather than a red line. See
  // handleMicrosoft.
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [msLoading, setMsLoading] = useState(false);
  const [appleLoading, setAppleLoading] = useState(false);
  // Apple sign-in exists only on iOS 13+, so the button is rendered from
  // what the device actually reports rather than from Platform.OS.
  const [appleReady, setAppleReady] = useState(false);
  // Play requires the terms to be accepted before a user can create content, so
  // the gate is on registration rather than on the first post.
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const setPendingEmailVerification = useAuthStore((s) => s.setPendingEmailVerification);
  const usernameStatus = useUsernameCheck(username);

  useEffect(() => {
    let alive = true;
    isAppleSignInAvailable()
      .then((ok) => { if (alive) setAppleReady(ok); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  async function handleSubmit() {
    setError('');
    setNotice('');
    if (!email.trim() || !password) { setError(t('errors.fillAllFields')); return; }
    if (mode === 'register') {
      if (!firstName.trim() || !lastName.trim()) { setError(t('errors.enterName')); return; }
      if (!isValidUsername(username)) { setError(t('auth.usernameInvalid')); return; }
      if (usernameStatus === 'taken') { setError(t('auth.usernameTaken')); return; }
      if (!acceptedTerms) { setError(t('terms.required')); return; }
    }
    setLoading(true);
    try {
      if (mode === 'register') {
        await registerUser(email.trim(), password, firstName.trim(), lastName.trim(), username);
        setPendingEmailVerification(true);
      } else {
        await loginUser(email.trim(), password);
      }
    } catch (e) {
      if (e instanceof Error && e.message === 'username-taken') setError(t('auth.usernameTaken'));
      else if (e instanceof Error && e.message === 'username-invalid') setError(t('auth.usernameInvalid'));
      else setError(getErrorMessage(e, t));
    } finally {
      setLoading(false);
    }
  }

  // The Microsoft path has no terms checkbox of its own: the notice sits
  // directly above the button, so tapping it is the consent, and the version
  // accepted is recorded server-side when the profile is created.
  async function handleMicrosoft() {
    setError('');
    setNotice('');
    setMsLoading(true);
    try {
      await signInWithMicrosoft();
    } catch (e) {
      const code = e instanceof Error ? e.message : '';
      // 'cancelled' means the browser closed without a redirect, and that is
      // two different things we cannot tell apart. One is backing out. The
      // other is a tenant that has not approved the app: Entra answers
      // AADSTS700016 on its own page and deliberately does not redirect to the
      // URI of an application it cannot find, so no error ever reaches us —
      // the user is left on a dead end and the app used to say nothing at all.
      //
      // So this is a neutral explanation rather than silence or a red line.
      // Somebody who really did back out reads one calm sentence; somebody
      // whose university blocks the app finally learns why, and that email
      // registration still works.
      if (code === 'cancelled') {
        setNotice(t('auth.microsoftIncomplete'));
        return;
      }
      if (code.includes('email-exists')) setError(t('errors.microsoftEmailExists'));
      else if (code.includes('email-unverified') || code.includes('email-missing')) {
        setError(t('errors.microsoftEmailUnverified'));
      } else setError(t('errors.microsoftFailed'));
    } finally {
      setMsLoading(false);
    }
  }

  // Same consent model as Microsoft: the notice sits directly above the
  // provider buttons, so the tap is the consent, and the accepted revision is
  // recorded server-side when the profile is created.
  async function handleApple() {
    if (appleLoading || loading) return;
    setError('');
    setNotice('');
    setAppleLoading(true);
    try {
      await signInWithApple();
    } catch (e) {
      const code = e instanceof Error ? e.message : '';
      // Dismissing the system sheet is not an error worth a red line.
      if (code === 'cancelled' || code === 'unavailable') return;
      setError(t('errors.appleFailed'));
    } finally {
      setAppleLoading(false);
    }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <TouchableOpacity style={styles.back} onPress={() => navigation.goBack()}>
          <Ionicons name="chevron-back" size={22} color={colors.secondaryText} />
        </TouchableOpacity>

        <Text style={styles.title}>
          {mode === 'register' ? t('auth.register') : t('auth.login')}
        </Text>

        {mode === 'register' && (
          <View style={styles.row}>
            <View style={[styles.inputWrap, { flex: 1 }]}>
              <View style={styles.fieldIcon}>
                <Ionicons name="person-outline" size={17} color={colors.secondaryText} />
              </View>
              <TextInput
                style={styles.input}
                placeholder={t('auth.firstName')}
                placeholderTextColor={colors.textSecondary}
                value={firstName}
                onChangeText={setFirstName}
                autoCapitalize="words"
              />
            </View>
            <View style={{ width: 10 }} />
            <View style={[styles.inputWrap, { flex: 1 }]}>
              <TextInput
                style={styles.input}
                placeholder={t('auth.lastName')}
                placeholderTextColor={colors.textSecondary}
                value={lastName}
                onChangeText={setLastName}
                autoCapitalize="words"
              />
            </View>
          </View>
        )}

        {mode === 'register' && (
          <>
            <View style={styles.inputWrap}>
              <View style={styles.fieldIcon}>
                <Ionicons name="at-outline" size={17} color={colors.secondaryText} />
              </View>
              <TextInput
                style={styles.input}
                placeholder={t('auth.username')}
                placeholderTextColor={colors.textSecondary}
                value={username}
                onChangeText={(v) => setUsername(v.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20))}
                autoCapitalize="none"
                autoCorrect={false}
              />
              {usernameStatus === 'checking' && <ActivityIndicator size="small" color={colors.textSecondary} />}
              {usernameStatus === 'available' && <Ionicons name="checkmark-circle" size={18} color={colors.success} />}
              {(usernameStatus === 'taken' || usernameStatus === 'invalid') && (
                <Ionicons name="close-circle" size={18} color={colors.notification} />
              )}
            </View>
            {(usernameStatus === 'available' || usernameStatus === 'taken' || usernameStatus === 'invalid') && (
              <Text style={[styles.usernameHint, {
                color: usernameStatus === 'available' ? colors.success : colors.notification,
              }]}>
                {usernameStatus === 'available'
                  ? t('auth.usernameAvailable')
                  : usernameStatus === 'taken'
                    ? t('auth.usernameTaken')
                    : t('auth.usernameInvalid')}
              </Text>
            )}
          </>
        )}

        <View style={styles.inputWrap}>
          <View style={styles.fieldIcon}>
            <Ionicons name="mail-outline" size={17} color={colors.secondaryText} />
          </View>
          <TextInput
            style={styles.input}
            placeholder={t('auth.email')}
            placeholderTextColor={colors.textSecondary}
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>

        <View style={styles.inputWrap}>
          <View style={styles.fieldIcon}>
            <Ionicons name="lock-closed-outline" size={17} color={colors.secondaryText} />
          </View>
          <TextInput
            style={styles.input}
            placeholder={t('auth.password')}
            placeholderTextColor={colors.textSecondary}
            value={password}
            onChangeText={setPassword}
            secureTextEntry={!showPassword}
          />
          <TouchableOpacity onPress={() => setShowPassword(!showPassword)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={18} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>

        {mode === 'login' && (
          <TouchableOpacity
            style={styles.forgotWrap}
            onPress={() => navigation.navigate('ForgotPassword')}
          >
            <Text style={styles.forgotText}>{t('auth.forgotPassword')}</Text>
          </TouchableOpacity>
        )}

        {/* Guideline 1.2 wants the agreement in front of the user before they
            register *or* log in, and it has to cover the provider buttons
            further down as well. It used to be a checkbox shown only while
            registering plus a line of fine print under the Microsoft button —
            a reviewer signing in with an existing account met neither. */}
        <View style={styles.termsBlock}>
          {mode === 'register' && (
            <TouchableOpacity
              style={styles.termsRow}
              onPress={() => setAcceptedTerms(!acceptedTerms)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: acceptedTerms }}
            >
              <View style={[styles.checkbox, acceptedTerms && styles.checkboxOn]}>
                {acceptedTerms && <Ionicons name="checkmark" size={14} color="#fff" />}
              </View>
              <Text style={styles.termsText}>{t('terms.acceptLabel')}</Text>
            </TouchableOpacity>
          )}
          <Text style={styles.providerNotice}>{t('auth.providerTermsNotice')}</Text>
          {/* The checkbox is consent to the terms. The privacy policy is
              notice, not something to consent to — so it sits beside the
              terms as a link the user can read before signing up, which is
              what Play and the GDPR's transparency duty expect. */}
          <View style={styles.termsLinks}>
            <TouchableOpacity onPress={() => Linking.openURL(TERMS_URL)}>
              <Text style={styles.termsLink}>{t('terms.open')}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => Linking.openURL(PRIVACY_URL)}>
              <Text style={styles.termsLink}>{t('settings.privacy')}</Text>
            </TouchableOpacity>
          </View>
        </View>

        {error ? <Text style={styles.error}>{error}</Text> : null}
        {notice ? <Text style={styles.notice}>{notice}</Text> : null}

        <TouchableOpacity
          style={[styles.btn, (loading || (mode === 'register' && !acceptedTerms)) && styles.btnDisabled]}
          onPress={handleSubmit}
          disabled={loading || (mode === 'register' && !acceptedTerms)}
        >
          {loading
            ? <ActivityIndicator color="#fff" />
            : <Text style={styles.btnText}>{mode === 'register' ? t('auth.next') : t('auth.login')}</Text>
          }
        </TouchableOpacity>

        <View style={styles.dividerRow}>
          <View style={styles.dividerLine} />
          <Text style={styles.dividerText}>{t('auth.or')}</Text>
          <View style={styles.dividerLine} />
        </View>

        {appleReady && (
          <View
            style={[styles.appleWrap, appleLoading && styles.btnDisabled]}
            pointerEvents={appleLoading || loading ? 'none' : 'auto'}
          >
            {/* Apple's own button rather than a styled copy: guideline 4.8 wants
                their artwork and wording, and it localises itself into all the
                languages the app ships. */}
            <AppleAuthentication.AppleAuthenticationButton
              buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
              buttonStyle={
                isDark
                  ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE
                  : AppleAuthentication.AppleAuthenticationButtonStyle.WHITE_OUTLINE
              }
              cornerRadius={16}
              style={styles.appleBtn}
              onPress={handleApple}
            />
          </View>
        )}

        <TouchableOpacity
          style={[styles.providerBtn, msLoading && styles.btnDisabled]}
          onPress={handleMicrosoft}
          disabled={msLoading || loading}
        >
          {msLoading
            ? <ActivityIndicator color={colors.textPrimary} />
            : (
              <>
                <Ionicons name="logo-microsoft" size={18} color={colors.textPrimary} />
                <Text style={styles.providerBtnText}>{t('auth.continueWithMicrosoft')}</Text>
              </>
            )
          }
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.switchMode}
          onPress={() => { setMode(mode === 'register' ? 'login' : 'register'); setError(''); }}
        >
          <Text style={styles.switchText}>
            {mode === 'register' ? t('auth.alreadyHaveAccount') : t('auth.noAccount')}
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function makeStyles(topInset: number, c: import('../../theme/colors').ColorPalette) {
  return StyleSheet.create({
    container: {
      flexGrow: 1,
      backgroundColor: c.background,
      paddingHorizontal: 24,
      paddingTop: topInset + 24,
      paddingBottom: 40,
    },
    back: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: c.primaryLight,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 32,
    },
    title: {
      fontSize: Typography.fontSizeXXL,
      fontWeight: Typography.fontWeightBold,
      color: c.textPrimary,
      marginBottom: 28,
    },
    row: { flexDirection: 'row', marginBottom: 12 },
    inputWrap: {
      backgroundColor: c.surface,
      borderWidth: 1.5,
      borderColor: c.border,
      borderRadius: 14,
      paddingLeft: 10,
      paddingRight: 16,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      marginBottom: 12,
    },
    // Each field's glyph sits in a soft brand-tinted chip instead of floating as
    // a thin grey outline. Same pattern as the profile menu rows, so the auth
    // screens stop looking like an unstyled system form.
    fieldIcon: {
      width: 32,
      height: 32,
      borderRadius: 10,
      backgroundColor: c.primaryLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    input: {
      flex: 1,
      fontSize: Typography.fontSizeMD,
      color: c.textPrimary,
      paddingVertical: 16,
    },
    error: {
      color: c.notification,
      fontSize: Typography.fontSizeSM,
      marginBottom: 12,
    },
    // Deliberately not `error`'s red: this says "that did not finish, and here
    // is why it might not have", which is information rather than a fault.
    notice: {
      color: c.textSecondary,
      fontSize: Typography.fontSizeSM,
      lineHeight: 19,
      marginBottom: 12,
    },
    // One agreement card rather than scattered fine print: it is the thing a
    // user — or a reviewer — has to see before any of the ways into the app.
    termsBlock: {
      marginBottom: 16,
      gap: 8,
      padding: 14,
      borderRadius: 14,
      backgroundColor: c.muted,
      borderWidth: 1,
      borderColor: c.border,
    },
    termsRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    checkbox: {
      width: 22,
      height: 22,
      borderRadius: 6,
      // Not the usual `border` token: this is the one control on the screen
      // that has to be noticed before it is used, and against the muted card
      // it sits on, a lavender hairline read as decoration. `textPrimary` is
      // near-black in light and near-white in dark, so it stays the strongest
      // outline available in either theme without hardcoding a colour.
      borderWidth: 2,
      borderColor: c.textPrimary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkboxOn: { backgroundColor: c.primary, borderColor: c.primary },
    termsText: { flex: 1, fontSize: Typography.fontSizeSM, color: c.textPrimary },
    // Wraps, because the two labels together are wider than the card in
    // several languages — Russian runs to "Открыть условия использования" plus
    // "Конфиденциальность" — and an unwrapped row pushed the second link off
    // the right edge instead of moving it to its own line. Separate row and
    // column gaps so the wrapped case does not inherit the 18 meant for the
    // space between them.
    termsLinks: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 6 },
    termsLink: {
      fontSize: Typography.fontSizeSM,
      color: c.primary,
      textDecorationLine: 'underline',
    },
    usernameHint: {
      fontSize: Typography.fontSizeSM,
      marginTop: -6,
      marginBottom: 10,
      marginLeft: 4,
    },
    btn: {
      backgroundColor: c.primary,
      borderRadius: 16,
      paddingVertical: 16,
      alignItems: 'center',
      marginTop: 8,
      shadowColor: c.primary,
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 0.25,
      shadowRadius: 12,
      elevation: 4,
    },
    btnDisabled: { opacity: 0.6 },
    btnText: {
      color: '#fff',
      fontSize: Typography.fontSizeMD,
      fontWeight: Typography.fontWeightSemiBold,
    },
    dividerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      marginTop: 20,
      marginBottom: 16,
    },
    dividerLine: { flex: 1, height: 1, backgroundColor: c.border },
    dividerText: {
      fontSize: Typography.fontSizeSM,
      color: c.textSecondary,
    },
    // Neutral surface rather than the brand violet: the primary button stays
    // the app's own signup, and a provider button that shouts louder than it
    // reads as the recommended path.
    providerBtn: {
      backgroundColor: c.surface,
      borderWidth: 1.5,
      borderColor: c.border,
      borderRadius: 16,
      paddingVertical: 16,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 10,
    },
    // Height matches providerBtn (16pt padding + one line of label) so the two
    // provider buttons read as a pair. The native button needs explicit bounds.
    appleWrap: { marginBottom: 12 },
    appleBtn: { width: '100%', height: 54 },
    providerBtnText: {
      color: c.textPrimary,
      fontSize: Typography.fontSizeMD,
      fontWeight: Typography.fontWeightSemiBold,
    },
    // Clickwrap notice. It sits inside the agreement card above every sign-in
    // path, so it is read before the tap rather than after it.
    providerNotice: {
      fontSize: Typography.fontSizeSM,
      color: c.textSecondary,
      lineHeight: 19,
    },
    switchMode: { alignItems: 'center', marginTop: 24 },
    switchText: {
      color: c.primary,
      fontSize: Typography.fontSizeSM,
      fontWeight: Typography.fontWeightMedium,
    },
    forgotWrap: { alignSelf: 'flex-end', marginBottom: 4 },
    forgotText: {
      color: c.primary,
      fontSize: Typography.fontSizeSM,
      fontWeight: Typography.fontWeightMedium,
    },
  });
}
