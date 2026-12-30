import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  View,
  Linking,
  StyleSheet,
  TouchableOpacity,
  FlatList,
  ActivityIndicator,
  Animated,
  Dimensions,
  Image,
  Modal,
  ScrollView,
  Alert,
} from 'react-native';
import TextInput from '../components/AppTextInput';
import Text from '../components/AppText';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useFocusEffect } from '@react-navigation/native';
import { logoutUser, updateUserProfile, deleteOwnAccount, getUserProfile, getReauthMethod } from '../services/authService';
import { useBlockStore } from '../store/useBlockStore';
import { TERMS_URL, PRIVACY_URL, SUPPORT_EMAIL, supportMailUrl, shareProfileUrl } from '../config/links';
import { shareUrl } from '../services/share';
import { uploadAvatar, deleteUploadedAvatar } from '../services/storageService';
import { deleteDiscussion, unsaveDiscussion, fetchUserDiscussions, fetchSavedDiscussions } from '../services/discussionService';
import { deletePost, unsavePost, fetchUserPosts, fetchSavedPosts } from '../services/postService';
import {
  countFollowers,
  saveProfileEdit,
  profileLinkSegment,
  isUsernameAvailable,
} from '../services/userService';
import { useUsernameCheck } from '../hooks/useUsernameCheck';
import { isValidUsername, normalizeUsername } from '../utils/mentions';
import { subscribeReports } from '../services/reportService';
import { formatTime } from '../utils/formatTime';
import { optimizeImage } from '../utils/imageOptimize';
import PhotoPickerSheet, { PickedAsset } from '../components/PhotoPickerSheet';
import PostDetailModal from './PostDetailModal';
import { setAppLanguage } from '../services/i18n';
import { syncUserLanguage } from '../services/pushService';
import { SUPPORTED_LANGS, LANGUAGE_LABELS } from '../services/i18n';
import type { AppLang } from '../services/i18n';
import { useThemeStore, ThemePreference } from '../store/useThemeStore';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../hooks/useTheme';
import { useAuthStore } from '../store/useAuthStore';
import { useFeedStore } from '../store/useFeedStore';
import { useNotificationStore } from '../store/useNotificationStore';
import { Discussion, Post, User } from '../types';
import { COUNTRIES, Country } from '../data/countries';
import { getRank } from '../utils/rank';
import { getFlagEmoji } from '../utils/flagEmoji';
import { useCountryName, useStoredCountryName } from '../utils/countryName';
import { usePostStore } from '../store/usePostStore';
import { ColorPalette } from '../theme/colors';
import { Typography } from '../theme/typography';
import AppImage from '../components/AppImage';
import Avatar from '../components/Avatar';
import EmptyState from '../components/EmptyState';

const SCREEN_WIDTH = Dimensions.get('window').width;
const MENU_W = Math.min(SCREEN_WIDTH * 0.78, 310);

// One source for the language list: codes from i18n's SUPPORTED_LANGS, labels
// from LANGUAGE_LABELS. A second copy here is exactly what finding H4 was
// about — a language could be loadable and still unreachable in this picker.
const LANGUAGES = SUPPORTED_LANGS.map((code) => ({ code, ...LANGUAGE_LABELS[code] }));

// How long a profile may go unrefreshed when nothing local signalled a change.
// Short enough that coming back after a while is current, long enough that a tab
// bounce costs nothing. See the focus effect for why a window alone is not enough.
const PROFILE_REFRESH_MS = 60_000;

export default function ProfileScreen({ navigation }: any) {
  const { t, i18n } = useTranslation();
  const cName = useCountryName();
  // `location` is a country name with no code stored beside it, so it is
  // translated by name rather than by code — see useStoredCountryName.
  const storedName = useStoredCountryName();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(colors, insets.top), [colors, insets.top]);
  const preference = useThemeStore((s) => s.preference);
  const setPreference = useThemeStore((s) => s.setPreference);
  const profile = useAuthStore((s) => s.profile);
  const setProfile = useAuthStore((s) => s.setProfile);
  const reset = useAuthStore((s) => s.reset);
  const isModerator = useAuthStore((s) => s.isModerator);
  const { removeDiscussion, toggleSaved } = useFeedStore();
  const { removePost, togglePostSaved } = usePostStore();
  const [tab, setTab] = useState<'posts' | 'discussions'>('posts');
  const [myPosts, setMyPosts] = useState<Post[]>([]);
  const [myDiscussions, setMyDiscussions] = useState<Discussion[]>([]);
  const [savedPosts, setSavedPosts] = useState<Post[]>([]);
  const [savedDiscussions, setSavedDiscussions] = useState<Discussion[]>([]);
  const [followersCount, setFollowersCount] = useState(0);
  const [pendingReports, setPendingReports] = useState(0);
  const [savedVisible, setSavedVisible] = useState(false);
  const [savedTab, setSavedTab] = useState<'posts' | 'discussions'>('posts');
  const [detailPost, setDetailPost] = useState<Post | null>(null);
  const [detailVisible, setDetailVisible] = useState(false);
  const [loading, setLoading] = useState(true);
  const [menuVisible, setMenuVisible] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [avatarSheetVisible, setAvatarSheetVisible] = useState(false);
  const [langModal, setLangModal] = useState(false);
  const [langSearch, setLangSearch] = useState('');
  const [themeModal, setThemeModal] = useState(false);
  const [blockedModal, setBlockedModal] = useState(false);
  const [blockedProfiles, setBlockedProfiles] = useState<User[]>([]);
  const [blockedLoading, setBlockedLoading] = useState(false);
  const [deleteModal, setDeleteModal] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [editVisible, setEditVisible] = useState(false);
  const [editFirstName, setEditFirstName] = useState('');
  const [editLastName, setEditLastName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editBio, setEditBio] = useState('');
  const [editNationality, setEditNationality] = useState<Country | null>(null);
  const [editLocation, setEditLocation] = useState<Country | null>(null);

  const [editPickerFor, setEditPickerFor] = useState<'nationality' | 'location' | null>(null);
  const [editSearch, setEditSearch] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  // Shown translated, saved in English: `name` stays the value written to the
  // profile and matched by every filter, `label` is only what the row shows.
  // Search takes either spelling, and the order follows the label so the list
  // reads alphabetically in the language on screen.
  const editCountryList = useMemo(() => {
    const q = editSearch.toLowerCase();
    return COUNTRIES
      .map((c) => ({ ...c, label: cName(c.code, c.name) }))
      .filter((c) => c.label.toLowerCase().includes(q) || c.name.toLowerCase().includes(q))
      .sort((a, b) => a.label.localeCompare(b.label, i18n.language));
  }, [editSearch, cName, i18n.language]);
  const menuAnim = useState(new Animated.Value(-MENU_W))[0];
  const editUsernameStatus = useUsernameCheck(editUsername, profile?.username);

  // Reloading on every focus meant five queries and a blocking spinner each time
  // the user came back to this tab — four of them unbounded. But a plain
  // staleness window would hide a post the author had just published, because
  // publishing happens from the tab bar and they are back here seconds later.
  //
  // So two conditions, not one: `contentVersion` catches "I just posted" exactly,
  // and the window catches "something changed elsewhere" — a follow, a like, an
  // accepted answer — which nothing local can know about. The first load is the
  // only one that shows the spinner; later ones refresh in place.
  const loadedAt = useRef(0);
  const loadedVersion = useRef(-1);
  const contentVersion = useFeedStore((s) => s.contentVersion);

  useFocusEffect(
    useCallback(() => {
      if (!profile?.uid) return;
      const first = loadedAt.current === 0;
      const changed = loadedVersion.current !== contentVersion;
      if (!first && !changed && Date.now() - loadedAt.current < PROFILE_REFRESH_MS) return;
      loadedAt.current = Date.now();
      loadedVersion.current = contentVersion;
      loadContent({ silent: !first });
    }, [profile?.uid, contentVersion]),
  );

  useEffect(() => {
    Animated.timing(menuAnim, {
      toValue: menuVisible ? 0 : -MENU_W,
      duration: 280,
      useNativeDriver: true,
    }).start();
  }, [menuVisible]);

  // Moderators get a live count of pending reports (the in-app "notification").
  useEffect(() => {
    if (!isModerator) return;
    const unsub = subscribeReports((all) =>
      setPendingReports(all.filter((r) => r.status === 'pending').length),
    );
    return unsub;
  }, [isModerator]);

  async function loadContent(opts?: { silent?: boolean }) {
    if (!profile?.uid) return;
    // Only the first load blocks the screen. A refresh behind an already-rendered
    // profile has no business replacing it with a spinner.
    if (!opts?.silent) setLoading(true);
    try {
      const [mineD, savedD, mineP, savedP, followers] = await Promise.all([
        fetchUserDiscussions(profile.uid),
        fetchSavedDiscussions(profile.uid),
        fetchUserPosts(profile.uid),
        fetchSavedPosts(profile.uid),
        countFollowers(profile.uid),
      ]);
      setMyDiscussions(mineD);
      setSavedDiscussions(savedD);
      setMyPosts(mineP);
      setSavedPosts(savedP);
      setFollowersCount(followers);
    } catch {
      Alert.alert(t('errors.generic'));
    } finally {
      setLoading(false);
    }
  }

  // Avatar picking goes through the app's own PhotoPickerSheet (same grid used
  // for post media) rather than the OS picker + its dated square-crop sheet.
  // The photo is downscaled by optimizeImage and rendered contentFit="cover",
  // so any aspect ratio fills the circle without a crop step.
  async function handleAvatarPicked(picked: PickedAsset[]) {
    setAvatarSheetVisible(false);
    const asset = picked[0];
    if (!asset || !profile?.uid) return;

    setUploadingPhoto(true);
    setPhotoError('');
    try {
      const optimized = await optimizeImage(asset.uri, asset.width || undefined, asset.height || undefined);
      const url = await uploadAvatar(profile.uid, optimized);
      try {
        await updateUserProfile(profile.uid, { photoURL: url });
      } catch (e) {
        // The file uploaded but the profile still points at the old photo, so
        // this one is already in Storage, already publicly readable, and
        // referenced by nothing — take it back out instead of leaving a stray
        // avatar that nothing will ever clean up.
        await deleteUploadedAvatar(profile.uid, url);
        throw e;
      }
      setProfile({ ...profile, photoURL: url });
    } catch {
      setPhotoError(t('errors.photoUploadFailed'));
    } finally {
      setUploadingPhoto(false);
    }
  }

  function handleDelete(id: string, authorId: string) {
    Alert.alert(
      t('deleteDiscussion.title'),
      t('deleteDiscussion.message'),
      [
        { text: t('deleteDiscussion.cancel'), style: 'cancel' },
        {
          text: t('deleteDiscussion.delete'),
          style: 'destructive',
          onPress: async () => {
            try {
              await deleteDiscussion(id, authorId);
              removeDiscussion(id);
              setMyDiscussions((prev) => prev.filter((d) => d.id !== id));
            } catch {
              Alert.alert(t('errors.generic'));
            }
          },
        },
      ],
    );
  }

  async function handleShareProfile() {
    if (!profile) return;
    setMenuVisible(false);
    const segment = await profileLinkSegment(profile.uid, profile.username);
    const name = `${profile.firstName ?? ''} ${profile.lastName ?? ''}`.trim();
    shareUrl(shareProfileUrl(segment), t('share.profile', { name }));
  }

  function openEditProfile() {
    setMenuVisible(false);
    setEditFirstName(profile?.firstName ?? '');
    setEditLastName(profile?.lastName ?? '');
    setEditUsername(profile?.username ?? '');
    setEditBio(profile?.bio ?? '');
    setEditNationality(COUNTRIES.find((c) => c.code === profile?.countryCode) ?? null);
    setEditLocation(COUNTRIES.find((c) => c.name === profile?.location) ?? null);
    setEditPickerFor(null);
    setEditSearch('');
    setEditVisible(true);
  }

  async function handleSaveProfile() {
    if (!profile?.uid || !editFirstName.trim() || !editLastName.trim() || !editNationality || !editLocation) return;
    const newUsername = normalizeUsername(editUsername);
    const usernameChanged = newUsername !== (profile.username ?? '');
    if (usernameChanged && !isValidUsername(newUsername)) { Alert.alert(t('auth.usernameInvalid')); return; }
    if (usernameChanged && editUsernameStatus === 'taken') { Alert.alert(t('auth.usernameTaken')); return; }
    setEditSaving(true);
    try {
      const updated = {
        firstName: editFirstName.trim(),
        lastName: editLastName.trim(),
        nationality: editNationality.name,
        countryCode: editNationality.code,
        location: editLocation.name,
        bio: editBio.trim(),
      };
      // The @handle and the rest of the form go in one batch: a half-applied
      // edit used to leave the server on the new handle and this screen on the
      // old one.
      await saveProfileEdit(
        profile.uid,
        updated,
        usernameChanged ? { from: profile.username, to: newUsername } : undefined,
      );
      setProfile({ ...profile, ...updated, ...(usernameChanged ? { username: newUsername } : {}) });
      setEditVisible(false);
    } catch {
      // Nothing landed — the batch is atomic. But every rules rejection looks
      // the same from here, so ask the registry which one it was rather than
      // guessing: a handle claimed in the race is the common case and deserves
      // its own message, anything else is a generic failure. Asking only on the
      // error path keeps it off the happy one.
      const taken =
        usernameChanged && !(await isUsernameAvailable(newUsername).catch(() => true));
      Alert.alert(taken ? t('auth.usernameTaken') : t('errors.generic'));
    } finally {
      setEditSaving(false);
    }
  }

  async function handleUnsave(id: string) {
    if (!profile?.uid) return;
    try {
      await unsaveDiscussion(profile.uid, id);
      setSavedDiscussions((prev) => prev.filter((d) => d.id !== id));
      toggleSaved(id, profile.uid);
    } catch {
      Alert.alert(t('errors.generic'));
    }
  }

  function handleDeletePost(id: string, authorId: string) {
    Alert.alert(
      t('deletePost.title'),
      t('deletePost.message'),
      [
        { text: t('deletePost.cancel'), style: 'cancel' },
        {
          text: t('deletePost.delete'),
          style: 'destructive',
          onPress: async () => {
            try {
              await deletePost(id, authorId);
              removePost(id);
              setMyPosts((prev) => prev.filter((p) => p.id !== id));
              setSavedPosts((prev) => prev.filter((p) => p.id !== id));
            } catch {
              Alert.alert(t('errors.generic'));
            }
          },
        },
      ],
    );
  }

  async function handleUnsavePost(id: string) {
    if (!profile?.uid) return;
    try {
      await unsavePost(profile.uid, id);
      setSavedPosts((prev) => prev.filter((p) => p.id !== id));
      togglePostSaved(id, profile.uid);
    } catch {
      Alert.alert(t('errors.generic'));
    }
  }

  function openPostDetail(post: Post) {
    setDetailPost(post);
    if (savedVisible) {
      setSavedVisible(false);
      setTimeout(() => setDetailVisible(true), 350);
    } else {
      setDetailVisible(true);
    }
  }

  // The block list holds uids; the list screen needs people, so their profiles
  // are fetched when it opens rather than kept in the store.
  async function openBlockedList() {
    setMenuVisible(false);
    setBlockedModal(true);
    setBlockedLoading(true);
    const ids = useBlockStore.getState().blocked;
    const people = await Promise.all(ids.map((id) => getUserProfile(id).catch(() => null)));
    setBlockedProfiles(people.filter((p): p is User => p !== null));
    setBlockedLoading(false);
  }

  async function handleUnblock(uid: string) {
    if (!profile?.uid) return;
    setBlockedProfiles((prev) => prev.filter((p) => p.uid !== uid));
    try {
      await useBlockStore.getState().unblock(profile.uid, uid);
    } catch {
      Alert.alert(t('block.failedTitle'), t('block.failed'));
      openBlockedList();
    }
  }

  // Signing out and deleting leave the same stale caches behind.
  function clearSession() {
    reset();
    useFeedStore.setState({ discussions: [], hasMore: true, isLoading: false });
    usePostStore.setState({ posts: [], hasMore: true, isLoading: false, filter: 'all' });
    useNotificationStore.getState().setNotifications([]);
    useBlockStore.getState().reset();
  }

  async function handleLogout() {
    setMenuVisible(false);
    await logoutUser();
    clearSession();
  }

  // An Apple or Microsoft account has no password to re-enter; it re-proves
  // itself through the provider instead, so the field is hidden for those.
  const needsPassword = getReauthMethod() === 'password';

  async function handleDeleteAccount() {
    if (deleting || (needsPassword && !deletePassword)) return;
    setDeleting(true);
    try {
      await deleteOwnAccount(needsPassword ? deletePassword : undefined);
      setDeleteModal(false);
      setMenuVisible(false);
      clearSession();
    } catch (e) {
      // Dismissing the provider's own sheet is a deliberate cancel, not a failure.
      if (e instanceof Error && e.message === 'cancelled') return;
      const code = (e as { code?: string })?.code ?? '';
      // Firebase reports a wrong password as invalid-credential on newer SDKs.
      const message =
        code.includes('wrong-password') || code.includes('invalid-credential')
          ? t('deleteAccount.wrongPassword')
          : code.includes('too-many-requests')
            ? t('deleteAccount.tooManyRequests')
            : t('deleteAccount.failed');
      Alert.alert(t('deleteAccount.title'), message);
    } finally {
      setDeleting(false);
      setDeletePassword('');
    }
  }

  const flag = profile?.countryCode ? getFlagEmoji(profile.countryCode) : '🌐';

  const initials = profile
    ? `${profile.firstName?.charAt(0) ?? ''}${profile.lastName?.charAt(0) ?? ''}`.toUpperCase()
    : '?';

  const points = profile?.points ?? 0;
  const rankKey = getRank(points);

  // Named once so the header pill and its disabled state can't drift apart.
  const editSaveDisabled =
    editSaving ||
    !editFirstName.trim() ||
    !editLastName.trim() ||
    !editNationality ||
    !editLocation ||
    editUsernameStatus === 'taken' ||
    editUsernameStatus === 'invalid';

  const mainData: (Post | Discussion)[] = tab === 'posts' ? myPosts : myDiscussions;

  const themeOptions: { value: ThemePreference; label: string; icon: React.ComponentProps<typeof Ionicons>['name'] }[] = [
    { value: 'system', label: t('settings.themeSystem'), icon: 'phone-portrait-outline' },
    { value: 'light', label: t('settings.themeLight'), icon: 'sunny-outline' },
    { value: 'dark', label: t('settings.themeDark'), icon: 'moon-outline' },
  ];

  function renderDiscussionCard(item: Discussion, variant: 'mine' | 'saved') {
    return (
      <TouchableOpacity
        style={styles.card}
        activeOpacity={0.85}
        onPress={() => {
          if (variant === 'saved') setSavedVisible(false);
          navigation.navigate('DiscussionDetail', { discussionId: item.id, question: item.question });
        }}
      >
        <Text style={styles.cardQuestion}>{item.question}</Text>
        <View style={styles.cardFooter}>
          <Text style={styles.cardMeta}>
            {t('feed.replies', { count: item.replyCount })}
          </Text>
          {variant === 'mine' ? (
            <TouchableOpacity
              onPress={(e) => { e.stopPropagation(); handleDelete(item.id, item.authorId); }}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="trash-outline" size={18} color={colors.notification} />
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              onPress={(e) => { e.stopPropagation(); handleUnsave(item.id); }}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="bookmark" size={18} color={colors.primary} />
            </TouchableOpacity>
          )}
        </View>
      </TouchableOpacity>
    );
  }

  function renderPostCard(item: Post, variant: 'mine' | 'saved') {
    return (
      <TouchableOpacity style={styles.card} activeOpacity={0.85} onPress={() => openPostDetail(item)}>
        <View style={styles.postCardRow}>
          {item.imageURLs && item.imageURLs.length > 0 ? (
            <AppImage source={{ uri: item.imageURLs[0] }} style={styles.postThumb} contentFit="cover" />
          ) : (
            <View style={[styles.postThumb, styles.postThumbEmpty]}>
              <Ionicons name="document-text-outline" size={22} color={colors.textSecondary} />
            </View>
          )}
          <View style={styles.postCardBody}>
            <Text style={styles.cardTitle} numberOfLines={2}>{item.title}</Text>
            <View style={styles.cardFooter}>
          <View style={styles.postMetaRow}>
            <Ionicons name="heart-outline" size={14} color={colors.textSecondary} />
            <Text style={styles.cardMetaMuted}>{item.likes?.length ?? 0}</Text>
            <Ionicons name="chatbubble-outline" size={13} color={colors.textSecondary} style={{ marginLeft: 12 }} />
            <Text style={styles.cardMetaMuted}>{item.commentCount ?? 0}</Text>
            <Text style={styles.cardTime}>{formatTime(item.createdAt, t)}</Text>
          </View>
          {variant === 'mine' ? (
            <TouchableOpacity
              onPress={(e) => { e.stopPropagation(); handleDeletePost(item.id, item.authorId); }}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="trash-outline" size={18} color={colors.notification} />
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              onPress={(e) => { e.stopPropagation(); handleUnsavePost(item.id); }}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="bookmark" size={18} color={colors.primary} />
            </TouchableOpacity>
          )}
            </View>
          </View>
        </View>
      </TouchableOpacity>
    );
  }

  // Rendered next to whichever surface is on top: a Modal only shows when it
  // sits in the visible tree, so the picker goes inside the edit sheet while
  // that's open and at the screen root otherwise.
  const avatarSheet = (
    <PhotoPickerSheet
      visible={avatarSheetVisible}
      maxSelect={1}
      onDone={handleAvatarPicked}
      onCancel={() => setAvatarSheetVisible(false)}
    />
  );

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        {/* Cover banner */}
        <View style={styles.coverBanner}>
          <View style={styles.bannerGlow} />
          <TouchableOpacity style={styles.menuBtnBanner} onPress={() => setMenuVisible(true)}>
            <Ionicons name="menu-outline" size={24} color="#fff" />
          </TouchableOpacity>
        </View>

        <View style={styles.profileContent}>
          <View style={styles.headerTopRow}>
            <TouchableOpacity onPress={() => setAvatarSheetVisible(true)} disabled={uploadingPhoto}>
              <View style={styles.avatar}>
                {profile?.photoURL ? (
                  <AppImage source={{ uri: profile.photoURL }} style={styles.avatarImage} contentFit="cover" />
                ) : (
                  <Text style={styles.avatarText}>{initials}</Text>
                )}
                {uploadingPhoto && (
                  <View style={styles.avatarOverlay}>
                    <ActivityIndicator color="#fff" size="small" />
                  </View>
                )}
                <View style={styles.avatarEditBadge}>
                  <Ionicons name="camera" size={11} color="#fff" />
                </View>
              </View>
            </TouchableOpacity>
            <View style={styles.rankPill}>
              <Ionicons name="ribbon" size={14} color="#fff" />
              <Text style={styles.rankPillText} numberOfLines={1}>
                {t(`rank.${rankKey}`)} · {t('rank.points', { count: points })}
              </Text>
            </View>
          </View>

          <Text style={styles.name}>{profile?.firstName} {profile?.lastName}</Text>
          {profile?.username ? <Text style={styles.handle}>@{profile.username}</Text> : null}
          <Text style={styles.nationality}>{flag}  {cName(profile?.countryCode, profile?.nationality)}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 2 }}>
            <Ionicons name="location-sharp" size={13} color={colors.textSecondary} style={{ marginRight: 4 }} />
            <Text style={styles.location}>{storedName(profile?.location ?? '')}</Text>
          </View>
          {profile?.bio ? <Text userContent style={styles.bio}>{profile.bio}</Text> : null}

          <View style={styles.statsCard}>
            <View style={styles.statItem}>
              <Text style={styles.statNum}>{myPosts.length}</Text>
              <Text style={styles.statLabel}>{t('profile.posts')}</Text>
            </View>
            <View style={styles.statDivider} />
            <TouchableOpacity
              style={styles.statItem}
              activeOpacity={0.7}
              onPress={() => profile?.uid && navigation.navigate('FollowList', { userId: profile.uid, initialTab: 'followers' })}
            >
              <Text style={styles.statNum}>{followersCount}</Text>
              <Text style={styles.statLabel}>{t('profile.followers')}</Text>
            </TouchableOpacity>
            <View style={styles.statDivider} />
            <TouchableOpacity
              style={styles.statItem}
              activeOpacity={0.7}
              onPress={() => profile?.uid && navigation.navigate('FollowList', { userId: profile.uid, initialTab: 'following' })}
            >
              <Text style={styles.statNum}>{profile?.following?.length ?? 0}</Text>
              <Text style={styles.statLabel}>{t('profile.followingCount')}</Text>
            </TouchableOpacity>
          </View>
          {photoError ? <Text style={styles.photoError}>{photoError}</Text> : null}
        </View>
      </View>

      <View style={styles.tabs}>
        <TouchableOpacity
          style={[styles.tab, tab === 'posts' && styles.tabActive]}
          onPress={() => setTab('posts')}
        >
          <Text style={[styles.tabText, tab === 'posts' && styles.tabTextActive]}>
            {t('profile.myPosts')}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tab, tab === 'discussions' && styles.tabActive]}
          onPress={() => setTab('discussions')}
        >
          <Text style={[styles.tabText, tab === 'discussions' && styles.tabTextActive]}>
            {t('profile.myDiscussions')}
          </Text>
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : (
        <FlatList
          data={mainData}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) =>
            tab === 'posts'
              ? renderPostCard(item as Post, 'mine')
              : renderDiscussionCard(item as Discussion, 'mine')
          }
          contentContainerStyle={mainData.length === 0 ? styles.center : { padding: 16, gap: 12, paddingBottom: 96 }}
          ListEmptyComponent={
            <EmptyState
              icon={tab === 'posts' ? 'document-text-outline' : 'chatbubbles-outline'}
              text={tab === 'posts' ? t('profile.noPosts') : t('profile.noDiscussions')}
              topOffset={60}
            />
          }
        />
      )}

      {menuVisible && (
        <TouchableOpacity
          style={styles.backdrop}
          activeOpacity={1}
          onPress={() => setMenuVisible(false)}
        />
      )}

      {/* ─── Side Menu ─── */}
      <Animated.View style={[styles.menu, { transform: [{ translateX: menuAnim }] }]}>
        {/* Brand header */}
        <View style={styles.menuBrand}>
          <Image
            source={require('../../assets/icon.png')}
            style={styles.menuLogoImg}
            resizeMode="contain"
          />
          <Text style={styles.menuAppName}>yOdin</Text>
          <TouchableOpacity style={styles.menuCloseBtn} onPress={() => setMenuVisible(false)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <Ionicons name="close" size={22} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>

        {/* Everything below the brand header scrolls: the item list grew past a
            short screen and Log out / Delete account fell off the bottom with no
            way to reach them. flexGrow keeps the spacer working — the actions
            still sit at the bottom when there is room, and scroll when not. */}
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={styles.menuScroll}
          showsVerticalScrollIndicator={false}
        >
        {/* User card — tap to open Edit Profile */}
        <TouchableOpacity style={styles.menuUserCard} onPress={openEditProfile} activeOpacity={0.82}>
          <Avatar
            photoURL={profile?.photoURL}
            name={profile ? `${profile.firstName} ${profile.lastName}` : ''}
            size={48}
          />
          <View style={styles.menuUserInfo}>
            <Text style={styles.menuUserName} numberOfLines={1}>
              {profile?.firstName} {profile?.lastName}
            </Text>
            <Text style={styles.menuUserNation} numberOfLines={1}>{flag} {cName(profile?.countryCode, profile?.nationality)}</Text>
            <View style={styles.menuUserRankRow}>
              <Ionicons name="ribbon" size={11} color={colors.primary} />
              <Text style={styles.menuUserRankText}> {t(`rank.${rankKey}`)}</Text>
              <Text style={styles.menuUserPts}> · {t('rank.points', { count: points })}</Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={15} color={colors.textSecondary} />
        </TouchableOpacity>

        {/* Account group */}
        <View style={styles.menuGroup}>
          <TouchableOpacity style={styles.menuItem} onPress={openEditProfile}>
            <View style={[styles.menuIconWrap, { backgroundColor: colors.primaryLight }]}>
              <Ionicons name="person-outline" size={18} color={colors.secondaryText} />
            </View>
            <Text style={styles.menuItemText}>{t('settings.editProfile')}</Text>
            <Ionicons name="chevron-forward" size={15} color={colors.textSecondary} />
          </TouchableOpacity>
          <TouchableOpacity style={styles.menuItem} onPress={handleShareProfile}>
            <View style={[styles.menuIconWrap, { backgroundColor: colors.primaryLight }]}>
              <Ionicons name="share-outline" size={18} color={colors.secondaryText} />
            </View>
            <Text style={styles.menuItemText}>{t('share.myProfile')}</Text>
            <Ionicons name="chevron-forward" size={15} color={colors.textSecondary} />
          </TouchableOpacity>
          <TouchableOpacity style={[styles.menuItem, styles.menuItemLast]} onPress={() => { setMenuVisible(false); setSavedTab('posts'); setSavedVisible(true); }}>
            <View style={[styles.menuIconWrap, { backgroundColor: colors.primaryLight }]}>
              <Ionicons name="bookmark-outline" size={18} color={colors.secondaryText} />
            </View>
            <Text style={styles.menuItemText}>{t('profile.saved')}</Text>
            <Ionicons name="chevron-forward" size={15} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>

        {/* Moderation group — only for users with the moderator claim */}
        {isModerator && (
          <View style={styles.menuGroup}>
            <TouchableOpacity
              style={[styles.menuItem, styles.menuItemLast]}
              onPress={() => { setMenuVisible(false); navigation.navigate('Reports'); }}
            >
              <View style={[styles.menuIconWrap, { backgroundColor: colors.notification + '18' }]}>
                <Ionicons name="shield-half-outline" size={18} color={colors.notification} />
              </View>
              <Text style={styles.menuItemText}>{t('moderation.title')}</Text>
              {pendingReports > 0 && (
                <View style={styles.menuBadge}>
                  <Text style={styles.menuBadgeText}>{pendingReports}</Text>
                </View>
              )}
              <Ionicons name="chevron-forward" size={15} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>
        )}

        {/* Preferences group */}
        <View style={styles.menuGroup}>
          <TouchableOpacity style={styles.menuItem} onPress={() => { setMenuVisible(false); setLangModal(true); }}>
            <View style={[styles.menuIconWrap, { backgroundColor: colors.primary + '18' }]}>
              <Ionicons name="globe-outline" size={18} color={colors.primary} />
            </View>
            <Text style={styles.menuItemText}>{t('settings.language')}</Text>
            <Ionicons name="chevron-forward" size={15} color={colors.textSecondary} />
          </TouchableOpacity>
          <TouchableOpacity style={styles.menuItem} onPress={() => { setMenuVisible(false); setThemeModal(true); }}>
            <View style={[styles.menuIconWrap, { backgroundColor: colors.accent + '18' }]}>
              <Ionicons name="contrast-outline" size={18} color={colors.accent} />
            </View>
            <Text style={styles.menuItemText}>{t('settings.theme')}</Text>
            <Ionicons name="chevron-forward" size={15} color={colors.textSecondary} />
          </TouchableOpacity>
          {/* Opens the published policy, not an in-app summary: the summary went
              stale against the real document (it predated Algolia and the
              post-deletion email hash), and Play expects the policy itself to be
              reachable from inside the app. */}
          <TouchableOpacity style={[styles.menuItem, styles.menuItemLast]} onPress={() => Linking.openURL(PRIVACY_URL)}>
            <View style={[styles.menuIconWrap, { backgroundColor: colors.success + '18' }]}>
              <Ionicons name="shield-checkmark-outline" size={18} color={colors.success} />
            </View>
            <Text style={styles.menuItemText}>{t('settings.privacy')}</Text>
            <Ionicons name="open-outline" size={15} color={colors.textSecondary} />
          </TouchableOpacity>
          <TouchableOpacity style={styles.menuItem} onPress={() => Linking.openURL(TERMS_URL)}>
            <View style={[styles.menuIconWrap, { backgroundColor: colors.primary + '18' }]}>
              <Ionicons name="document-text-outline" size={18} color={colors.primary} />
            </View>
            <Text style={styles.menuItemText}>{t('terms.title')}</Text>
            <Ionicons name="open-outline" size={15} color={colors.textSecondary} />
          </TouchableOpacity>
          <TouchableOpacity style={[styles.menuItem, styles.menuItemLast]} onPress={openBlockedList}>
            <View style={[styles.menuIconWrap, { backgroundColor: colors.textSecondary + '18' }]}>
              <Ionicons name="hand-left-outline" size={18} color={colors.textSecondary} />
            </View>
            <Text style={styles.menuItemText}>{t('block.listTitle')}</Text>
            <Ionicons name="chevron-forward" size={15} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>

        {/* Support. Its own group rather than a row in the one above, because
            the note underneath is the actual content: a row alone would show an
            address with no indication that anyone reads it or when. The address
            is printed as well as linked so a device without a configured mail
            app still leaves something to copy. */}
        <View style={styles.menuGroup}>
          <TouchableOpacity
            style={[styles.menuItem, styles.menuItemLast]}
            onPress={() => Linking.openURL(supportMailUrl).catch(() => {})}
          >
            <View style={[styles.menuIconWrap, { backgroundColor: colors.accent + '18' }]}>
              <Ionicons name="help-buoy-outline" size={18} color={colors.accent} />
            </View>
            <Text style={styles.menuItemText}>{t('support.title')}</Text>
            <Ionicons name="mail-outline" size={15} color={colors.textSecondary} />
          </TouchableOpacity>
          <Text style={styles.menuNote}>{t('support.note', { email: SUPPORT_EMAIL })}</Text>
        </View>

        <View style={{ flex: 1 }} />

        {/* Logout */}
        <View style={[styles.menuGroup, { marginBottom: Math.max(insets.bottom, 16) + 8 }]}>
          <TouchableOpacity style={[styles.menuItem, styles.menuItemLast]} onPress={handleLogout}>
            <View style={[styles.menuIconWrap, { backgroundColor: colors.notification + '18' }]}>
              <Ionicons name="log-out-outline" size={18} color={colors.notification} />
            </View>
            <Text style={[styles.menuItemText, { color: colors.notification }]}>
              {t('profile.logout')}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.menuItem, styles.menuItemLast]}
            onPress={() => { setMenuVisible(false); setDeletePassword(''); setDeleteModal(true); }}
          >
            <View style={[styles.menuIconWrap, { backgroundColor: colors.notification + '18' }]}>
              <Ionicons name="trash-outline" size={18} color={colors.notification} />
            </View>
            <Text style={[styles.menuItemText, { color: colors.notification }]}>
              {t('deleteAccount.title')}
            </Text>
          </TouchableOpacity>
        </View>
        </ScrollView>
      </Animated.View>

      {/* ─── Edit Profile ─── */}
      <Modal visible={editVisible} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setEditVisible(false)} statusBarTranslucent navigationBarTranslucent>
        <View style={styles.editSheet}>
          {editPickerFor === null ? (
            <>
              {/* Save lives in the header, not pinned under the form: the
                  keyboard used to sit on top of a bottom button, so the user had
                  to dismiss it before saving. Up here it is always reachable, and
                  it matches the Cancel / Title / action-pill header the New Post
                  and New Discussion sheets already use. */}
              <View style={styles.editHeader}>
                <TouchableOpacity onPress={() => setEditVisible(false)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                  <Ionicons name="close" size={24} color={colors.textSecondary} />
                </TouchableOpacity>
                <Text style={styles.editTitle}>{t('editProfile.title')}</Text>
                <TouchableOpacity
                  style={[styles.savePill, editSaveDisabled && styles.savePillDisabled]}
                  onPress={handleSaveProfile}
                  disabled={editSaveDisabled}
                >
                  {editSaving
                    ? <ActivityIndicator color="#fff" size="small" />
                    : <Text style={styles.savePillText}>{t('editProfile.save')}</Text>
                  }
                </TouchableOpacity>
              </View>

              {/* Avatar */}
              <View style={styles.editAvatarSection}>
                <TouchableOpacity onPress={() => setAvatarSheetVisible(true)} disabled={uploadingPhoto} activeOpacity={0.8}>
                  <View style={styles.editAvatarWrap}>
                    {profile?.photoURL
                      ? <AppImage source={{ uri: profile.photoURL }} style={styles.editAvatarImg} contentFit="cover" />
                      : <Text style={styles.editAvatarInitials}>{initials}</Text>
                    }
                    {uploadingPhoto && (
                      <View style={styles.avatarOverlay}>
                        <ActivityIndicator color="#fff" size="small" />
                      </View>
                    )}
                    <View style={styles.editAvatarCamera}>
                      <Ionicons name="camera" size={15} color="#fff" />
                    </View>
                  </View>
                </TouchableOpacity>
                <Text style={styles.editAvatarHint}>{t('settings.editProfile')}</Text>
                {photoError ? <Text style={[styles.photoError, { marginTop: 4 }]}>{photoError}</Text> : null}
              </View>

              <ScrollView
                style={{ flex: 1 }}
                contentContainerStyle={styles.editBody}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="interactive"
                showsVerticalScrollIndicator={false}
              >
                <Text style={styles.editLabel}>{t('auth.firstName')}</Text>
                <TextInput
                  style={styles.editInput}
                  value={editFirstName}
                  onChangeText={setEditFirstName}
                  placeholder={t('auth.firstName')}
                  placeholderTextColor={colors.textSecondary}
                  autoCorrect={false}
                />

                <Text style={styles.editLabel}>{t('auth.lastName')}</Text>
                <TextInput
                  style={styles.editInput}
                  value={editLastName}
                  onChangeText={setEditLastName}
                  placeholder={t('auth.lastName')}
                  placeholderTextColor={colors.textSecondary}
                  autoCorrect={false}
                />

                <Text style={styles.editLabel}>{t('auth.username')}</Text>
                <TextInput
                  style={styles.editInput}
                  value={editUsername}
                  onChangeText={(v) => setEditUsername(v.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20))}
                  placeholder={t('auth.username')}
                  placeholderTextColor={colors.textSecondary}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                {(editUsernameStatus === 'available' || editUsernameStatus === 'taken' || editUsernameStatus === 'invalid') && (
                  <Text style={[styles.usernameHint, {
                    color: editUsernameStatus === 'available' ? colors.success : colors.notification,
                  }]}>
                    {editUsernameStatus === 'available'
                      ? t('auth.usernameAvailable')
                      : editUsernameStatus === 'taken'
                        ? t('auth.usernameTaken')
                        : t('auth.usernameInvalid')}
                  </Text>
                )}

                <Text style={styles.editLabel}>{t('editProfile.bio')}</Text>
                <TextInput
                  style={[styles.editInput, styles.editBioInput]}
                  value={editBio}
                  onChangeText={(v) => setEditBio(v.slice(0, 160))}
                  userContent
                  placeholder={t('editProfile.bioHint')}
                  placeholderTextColor={colors.textSecondary}
                  multiline
                />

                <Text style={styles.editLabel}>{t('editProfile.nationality')}</Text>
                <TouchableOpacity style={styles.pickerBtn} onPress={() => { setEditSearch(''); setEditPickerFor('nationality'); }}>
                  {editNationality
                    ? <Text style={styles.pickerValue}>{editNationality.flag}  {cName(editNationality.code, editNationality.name)}</Text>
                    : <Text style={styles.pickerPlaceholder}>{t('auth.selectNationality')}</Text>
                  }
                  <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
                </TouchableOpacity>

                <Text style={styles.editLabel}>{t('editProfile.location')}</Text>
                <TouchableOpacity style={styles.pickerBtn} onPress={() => { setEditSearch(''); setEditPickerFor('location'); }}>
                  {editLocation
                    ? <Text style={styles.pickerValue}>{editLocation.flag}  {cName(editLocation.code, editLocation.name)}</Text>
                    : <Text style={styles.pickerPlaceholder}>{t('auth.selectLocation')}</Text>
                  }
                  <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
                </TouchableOpacity>
              </ScrollView>
            </>
          ) : (
            <>
              <View style={styles.editHeader}>
                <TouchableOpacity onPress={() => setEditPickerFor(null)}>
                  <Ionicons name="arrow-back" size={24} color={colors.textSecondary} />
                </TouchableOpacity>
                <Text style={styles.editTitle}>
                  {editPickerFor === 'nationality' ? t('auth.selectNationalityTitle') : t('auth.selectLocationTitle')}
                </Text>
                <View style={{ width: 24 }} />
              </View>
              <TextInput
                style={styles.editSearch}
                placeholder={t('auth.search')}
                placeholderTextColor={colors.textSecondary}
                value={editSearch}
                onChangeText={setEditSearch}
                autoCorrect={false}
                autoFocus
              />
              <FlatList
                data={editCountryList}
                keyExtractor={(item) => item.code}
                renderItem={({ item }) => (
                  <TouchableOpacity
                    style={styles.countryItem}
                    onPress={() => {
                      if (editPickerFor === 'nationality') setEditNationality(item);
                      else setEditLocation(item);
                      setEditPickerFor(null);
                    }}
                  >
                    <Text style={styles.countryFlag}>{item.flag}</Text>
                    <Text style={styles.countryName}>{item.label}</Text>
                    {((editPickerFor === 'nationality' && editNationality?.code === item.code) ||
                      (editPickerFor === 'location' && editLocation?.name === item.name)) && (
                      <Ionicons name="checkmark" size={20} color={colors.primary} style={{ marginLeft: 'auto' }} />
                    )}
                  </TouchableOpacity>
                )}
              />
            </>
          )}
          {editVisible ? avatarSheet : null}
        </View>
      </Modal>

      {/* Language picker */}
      <Modal
        visible={langModal}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => { setLangModal(false); setLangSearch(''); }}
        statusBarTranslucent
        navigationBarTranslucent
      >
        <View style={styles.editSheet}>
          <View style={styles.editHeader}>
            <TouchableOpacity onPress={() => { setLangModal(false); setLangSearch(''); }}>
              <Ionicons name="close" size={24} color={colors.textSecondary} />
            </TouchableOpacity>
            <Text style={styles.editTitle}>{t('settings.language')}</Text>
            <View style={{ width: 24 }} />
          </View>
          <TextInput
            style={styles.editSearch}
            placeholder={t('auth.search')}
            placeholderTextColor={colors.textSecondary}
            value={langSearch}
            onChangeText={setLangSearch}
            autoCorrect={false}
          />
          <FlatList
            data={LANGUAGES.filter((l) => l.label.toLowerCase().includes(langSearch.toLowerCase()))}
            keyExtractor={(item) => item.code}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => (
              <TouchableOpacity
                style={styles.countryItem}
                onPress={async () => {
                await setAppLanguage(item.code as AppLang);
                // The server writes push text, so it needs to know which
                // language to write it in.
                if (profile?.uid) syncUserLanguage(profile.uid, item.code);
                setLangModal(false);
                setLangSearch('');
              }}
              >
                <Text style={styles.countryFlag}>{item.flag}</Text>
                <Text style={styles.countryName}>{item.label}</Text>
                {i18n.language === item.code && (
                  <Ionicons name="checkmark" size={20} color={colors.primary} style={{ marginLeft: 'auto' }} />
                )}
              </TouchableOpacity>
            )}
          />
        </View>
      </Modal>

      {/* Theme picker */}
      <Modal visible={themeModal} transparent animationType="fade" onRequestClose={() => setThemeModal(false)} statusBarTranslucent navigationBarTranslucent>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setThemeModal(false)}>
          <View style={styles.langSheet}>
            <Text style={styles.langTitle}>{t('settings.theme')}</Text>
            {themeOptions.map((opt) => (
              <TouchableOpacity
                key={opt.value}
                style={styles.langItem}
                onPress={() => { setPreference(opt.value); setThemeModal(false); }}
              >
                <Ionicons name={opt.icon} size={22} color={colors.primary} />
                <Text style={styles.langLabel}>{opt.label}</Text>
                {preference === opt.value && (
                  <Ionicons name="checkmark" size={20} color={colors.primary} style={{ marginLeft: 'auto' }} />
                )}
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>

      {/* Blocked accounts */}
      <Modal visible={blockedModal} transparent animationType="slide" onRequestClose={() => setBlockedModal(false)} statusBarTranslucent navigationBarTranslucent>
        <View style={styles.privacySheet}>
          <View style={styles.privacyHeader}>
            <Text style={styles.privacyTitle}>{t('block.listTitle')}</Text>
            <TouchableOpacity onPress={() => setBlockedModal(false)}>
              <Text style={styles.privacyClose}>✕</Text>
            </TouchableOpacity>
          </View>
          {blockedLoading ? (
            <ActivityIndicator style={{ marginTop: 32 }} color={colors.primary} />
          ) : (
            <FlatList
              data={blockedProfiles}
              keyExtractor={(item) => item.uid}
              contentContainerStyle={blockedProfiles.length === 0 ? { flex: 1 } : { padding: 16, gap: 8 }}
              ListEmptyComponent={
                <EmptyState icon="hand-left-outline" text={t('block.listEmpty')} topOffset={60} />
              }
              renderItem={({ item }) => (
                <View style={styles.blockedRow}>
                  <Avatar photoURL={item.photoURL} name={`${item.firstName} ${item.lastName}`} size={40} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.blockedName}>{item.firstName} {item.lastName}</Text>
                    {item.username ? <Text style={styles.blockedHandle}>@{item.username}</Text> : null}
                  </View>
                  <TouchableOpacity style={styles.unblockChip} onPress={() => handleUnblock(item.uid)}>
                    <Text style={styles.unblockChipText}>{t('block.unblock')}</Text>
                  </TouchableOpacity>
                </View>
              )}
            />
          )}
        </View>
      </Modal>

      {/* Delete account */}
      <Modal visible={deleteModal} transparent animationType="slide" onRequestClose={() => setDeleteModal(false)} statusBarTranslucent navigationBarTranslucent>
        <View style={styles.privacySheet}>
          <View style={styles.privacyHeader}>
            <Text style={styles.privacyTitle}>{t('deleteAccount.title')}</Text>
            <TouchableOpacity onPress={() => setDeleteModal(false)} disabled={deleting}>
              <Text style={styles.privacyClose}>✕</Text>
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={styles.privacyBody} keyboardShouldPersistTaps="handled">
            <View style={styles.deleteWarning}>
              <Ionicons name="warning-outline" size={20} color={colors.notification} />
              <Text style={styles.deleteWarningText}>{t('deleteAccount.message')}</Text>
            </View>
            <Text style={styles.privacyText}>{t('deleteAccount.kept')}</Text>

            {needsPassword && (
              <>
                <Text style={[styles.editLabel, { marginTop: 28 }]}>{t('deleteAccount.password')}</Text>
                <TextInput
                  style={styles.editInput}
                  value={deletePassword}
                  onChangeText={setDeletePassword}
                  placeholder={t('deleteAccount.passwordPlaceholder')}
                  placeholderTextColor={colors.textSecondary}
                  secureTextEntry
                  autoCapitalize="none"
                  autoComplete="current-password"
                  editable={!deleting}
                />
              </>
            )}

            <TouchableOpacity
              style={[
                styles.deleteButton,
                !needsPassword && { marginTop: 28 },
                ((needsPassword && !deletePassword) || deleting) && styles.deleteButtonDisabled,
              ]}
              onPress={handleDeleteAccount}
              disabled={(needsPassword && !deletePassword) || deleting}
            >
              {deleting ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.deleteButtonText}>{t('deleteAccount.confirm')}</Text>
              )}
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setDeleteModal(false)} disabled={deleting}>
              <Text style={styles.deleteCancelText}>{t('deleteAccount.cancel')}</Text>
            </TouchableOpacity>
          </ScrollView>
        </View>
      </Modal>

      {/* Saved */}
      <Modal visible={savedVisible} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setSavedVisible(false)} statusBarTranslucent navigationBarTranslucent>
        <View style={styles.editSheet}>
          <View style={styles.editHeader}>
            <TouchableOpacity onPress={() => setSavedVisible(false)}>
              <Ionicons name="close" size={24} color={colors.textSecondary} />
            </TouchableOpacity>
            <Text style={styles.editTitle}>{t('profile.saved')}</Text>
            <View style={{ width: 24 }} />
          </View>

          <View style={styles.tabs}>
            <TouchableOpacity
              style={[styles.tab, savedTab === 'posts' && styles.tabActive]}
              onPress={() => setSavedTab('posts')}
            >
              <Text style={[styles.tabText, savedTab === 'posts' && styles.tabTextActive]}>
                {t('profile.posts')}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.tab, savedTab === 'discussions' && styles.tabActive]}
              onPress={() => setSavedTab('discussions')}
            >
              <Text style={[styles.tabText, savedTab === 'discussions' && styles.tabTextActive]}>
                {t('profile.discussions')}
              </Text>
            </TouchableOpacity>
          </View>

          <FlatList
            data={(savedTab === 'posts' ? savedPosts : savedDiscussions) as (Post | Discussion)[]}
            keyExtractor={(item) => item.id}
            renderItem={({ item }) =>
              savedTab === 'posts'
                ? renderPostCard(item as Post, 'saved')
                : renderDiscussionCard(item as Discussion, 'saved')
            }
            contentContainerStyle={
              (savedTab === 'posts' ? savedPosts : savedDiscussions).length === 0
                ? styles.center
                : { padding: 16, gap: 12 }
            }
            ListEmptyComponent={
              <EmptyState
                icon="bookmark-outline"
                text={savedTab === 'posts' ? t('profile.noSavedPosts') : t('profile.noSaved')}
                topOffset={60}
              />
            }
          />
        </View>
      </Modal>

      <PostDetailModal
        visible={detailVisible}
        postId={detailPost?.id ?? null}
        fallbackPost={detailPost}
        onClose={() => setDetailVisible(false)}
        onOpenProfile={(userId) => {
          setDetailVisible(false);
          setTimeout(() => navigation.navigate('UserProfile', { userId }), 250);
        }}
      />

      {!editVisible ? avatarSheet : null}
    </View>
  );
}

function makeStyles(c: ColorPalette, topInset: number) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    header: {
      backgroundColor: c.surface,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    coverBanner: {
      height: topInset + 88,
      backgroundColor: c.primary,
      overflow: 'hidden',
      justifyContent: 'flex-end',
      alignItems: 'flex-end',
      paddingTop: topInset,
      paddingRight: 16,
      paddingBottom: 12,
    },
    bannerGlow: {
      position: 'absolute',
      width: 260,
      height: 260,
      borderRadius: 130,
      backgroundColor: 'rgba(255,255,255,0.09)',
      left: -60,
      top: -60,
    },
    menuBtnBanner: {
      width: 38,
      height: 38,
      borderRadius: 19,
      backgroundColor: 'rgba(255,255,255,0.18)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    profileContent: {
      paddingHorizontal: 20,
      paddingBottom: 18,
    },
    headerTopRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      marginBottom: 12,
    },
    avatar: {
      width: 84,
      height: 84,
      borderRadius: 42,
      backgroundColor: c.primaryLight,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 20,
      marginTop: -32,
      borderWidth: 3,
      borderColor: c.surface,
    },
    avatarText: {
      fontSize: Typography.fontSizeXXL,
      fontWeight: Typography.fontWeightBold,
      color: c.secondaryText,
    },
    rankPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: c.primary,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 16,
      maxWidth: 190,
    },
    rankPillText: { color: '#fff', fontSize: Typography.fontSizeXS, fontWeight: Typography.fontWeightBold, flexShrink: 1 },
    statsCard: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 16,
      paddingVertical: 14,
      marginTop: 14,
    },
    statItem: { flex: 1, alignItems: 'center' },
    statDivider: { width: 1, height: 30, backgroundColor: c.border },
    statNum: { fontSize: Typography.fontSizeLG, fontWeight: Typography.fontWeightBold, color: c.textPrimary },
    statLabel: { fontSize: Typography.fontSizeXS, color: c.textSecondary, marginTop: 2 },
    name: {
      fontSize: Typography.fontSizeLG,
      fontWeight: Typography.fontWeightBold,
      color: c.textPrimary,
      marginBottom: 2,
    },
    nationality: {
      fontSize: Typography.fontSizeSM,
      color: c.textSecondary,
      marginBottom: 2,
    },
    location: { fontSize: Typography.fontSizeSM, color: c.textSecondary },
    handle: { fontSize: Typography.fontSizeSM, color: c.primary, fontWeight: Typography.fontWeightMedium, marginBottom: 6 },
    bio: { fontSize: Typography.fontSizeSM, color: c.textPrimary, lineHeight: 20, marginTop: 8 },
    photoError: {
      fontSize: Typography.fontSizeXS,
      color: c.notification,
      marginTop: 4,
    },
    tabs: {
      flexDirection: 'row',
      gap: 8,
      paddingHorizontal: 16,
      paddingVertical: 12,
      backgroundColor: c.background,
    },
    tab: {
      flex: 1,
      paddingVertical: 10,
      alignItems: 'center',
      borderRadius: 12,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
    },
    tabActive: { backgroundColor: c.primary, borderColor: c.primary },
    tabText: {
      fontSize: Typography.fontSizeSM,
      fontWeight: Typography.fontWeightSemiBold,
      color: c.textSecondary,
    },
    tabTextActive: { color: '#fff' },
    center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
    avatarImage: {
      width: 80,
      height: 80,
      borderRadius: 40,
    },
    avatarOverlay: {
      ...StyleSheet.absoluteFill,
      backgroundColor: 'rgba(0,0,0,0.45)',
      borderRadius: 40,
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatarEditBadge: {
      position: 'absolute',
      bottom: 0,
      right: 0,
      backgroundColor: c.primary,
      width: 24,
      height: 24,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
    },
    card: {
      backgroundColor: c.surface,
      borderRadius: 20,
      padding: 16,
      shadowColor: c.primary,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.07,
      shadowRadius: 10,
      elevation: 2,
    },
    cardQuestion: {
      fontSize: Typography.fontSizeMD,
      color: c.textPrimary,
      marginBottom: 8,
      lineHeight: 22,
    },
    cardFooter: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginTop: 8,
    },
    cardMeta: { fontSize: Typography.fontSizeSM, color: c.primary },
    cardTitle: {
      fontSize: Typography.fontSizeMD,
      fontWeight: Typography.fontWeightSemiBold,
      color: c.textPrimary,
      marginBottom: 4,
    },
    postCardRow: { flexDirection: 'row', gap: 12 },
    postThumb: { width: 76, height: 76, borderRadius: 12, backgroundColor: c.background },
    postThumbEmpty: { alignItems: 'center', justifyContent: 'center' },
    postCardBody: { flex: 1, justifyContent: 'space-between', minHeight: 76 },
    postMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    cardMetaMuted: { fontSize: Typography.fontSizeXS, color: c.textSecondary },
    cardTime: { fontSize: Typography.fontSizeXS, color: c.textSecondary, marginLeft: 12 },
    backdrop: {
      ...StyleSheet.absoluteFill,
      backgroundColor: 'rgba(0,0,0,0.35)',
      zIndex: 10,
    },

    // ─── Side Menu ───
    menu: {
      position: 'absolute',
      left: 0,
      top: 0,
      bottom: 0,
      width: MENU_W,
      backgroundColor: c.surface,
      zIndex: 11,
      shadowColor: '#000',
      shadowOffset: { width: 6, height: 0 },
      shadowOpacity: 0.18,
      shadowRadius: 16,
      elevation: 10,
      flexDirection: 'column',
    },
    menuBrand: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 20,
      paddingTop: topInset + 16,
      paddingBottom: 16,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    menuLogoImg: {
      width: 36,
      height: 36,
      borderRadius: 9,
    },
    menuAppName: {
      flex: 1,
      fontSize: Typography.fontSizeXL,
      fontWeight: Typography.fontWeightBold,
      color: c.textPrimary,
    },
    menuCloseBtn: {
      padding: 4,
    },
    menuUserCard: {
      flexDirection: 'row',
      alignItems: 'center',
      marginHorizontal: 16,
      marginTop: 16,
      marginBottom: 4,
      padding: 14,
      backgroundColor: c.background,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: c.border,
    },
    menuUserInfo: {
      flex: 1,
      marginLeft: 12,
      marginRight: 6,
    },
    menuUserName: {
      fontSize: Typography.fontSizeSM,
      fontWeight: Typography.fontWeightBold,
      color: c.textPrimary,
      marginBottom: 2,
    },
    menuUserNation: {
      fontSize: Typography.fontSizeXS,
      color: c.textSecondary,
      marginBottom: 3,
    },
    menuUserRankRow: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    menuUserRankText: {
      fontSize: Typography.fontSizeXS,
      color: c.primary,
      fontWeight: Typography.fontWeightSemiBold,
    },
    menuUserPts: {
      fontSize: Typography.fontSizeXS,
      color: c.textSecondary,
    },
    // flexGrow, not flex: the body may outgrow the screen and scroll, while a
    // short menu still stretches so the spacer can push logout to the bottom.
    menuScroll: { flexGrow: 1 },
    menuGroup: {
      marginHorizontal: 16,
      marginTop: 12,
      backgroundColor: c.background,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: c.border,
      overflow: 'hidden',
    },
    menuItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 13,
      paddingHorizontal: 14,
      gap: 12,
      backgroundColor: c.surface,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    menuItemLast: {
      borderBottomWidth: 0,
    },
    menuIconWrap: {
      width: 34,
      height: 34,
      borderRadius: 9,
      alignItems: 'center',
      justifyContent: 'center',
    },
    menuItemText: {
      flex: 1,
      fontSize: Typography.fontSizeSM,
      color: c.textPrimary,
      fontWeight: Typography.fontWeightMedium,
    },
    // Sits inside the group, under its row, separated by the same hairline the
    // rows use so it reads as part of the block rather than loose text.
    menuNote: {
      paddingHorizontal: 14,
      paddingTop: 10,
      paddingBottom: 12,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
      fontSize: Typography.fontSizeXS,
      lineHeight: 17,
      color: c.textSecondary,
    },
    menuBadge: {
      minWidth: 20,
      height: 20,
      borderRadius: 10,
      paddingHorizontal: 6,
      marginRight: 6,
      backgroundColor: c.notification,
      alignItems: 'center',
      justifyContent: 'center',
    },
    menuBadgeText: { color: '#fff', fontSize: Typography.fontSizeXS, fontWeight: Typography.fontWeightBold },

    // ─── Edit Profile ───
    editAvatarSection: {
      alignItems: 'center',
      paddingVertical: 24,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
      backgroundColor: c.surface,
    },
    editAvatarWrap: {
      width: 96,
      height: 96,
      borderRadius: 48,
      backgroundColor: c.primaryLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    editAvatarImg: {
      width: 96,
      height: 96,
      borderRadius: 48,
    },
    editAvatarInitials: {
      fontSize: 32,
      fontWeight: Typography.fontWeightBold,
      color: c.secondaryText,
    },
    editAvatarCamera: {
      position: 'absolute',
      bottom: 2,
      right: 2,
      backgroundColor: c.primary,
      width: 28,
      height: 28,
      borderRadius: 14,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 2,
      borderColor: c.surface,
    },
    editAvatarHint: {
      marginTop: 10,
      fontSize: Typography.fontSizeXS,
      color: c.primary,
      fontWeight: Typography.fontWeightMedium,
    },

    // ─── Modals shared ───
    modalOverlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.4)',
      justifyContent: 'center',
      alignItems: 'center',
    },
    langSheet: {
      backgroundColor: c.surface,
      borderRadius: 20,
      padding: 24,
      width: SCREEN_WIDTH * 0.8,
    },
    langTitle: {
      fontSize: Typography.fontSizeLG,
      fontWeight: Typography.fontWeightBold,
      color: c.textPrimary,
      marginBottom: 20,
      textAlign: 'center',
    },
    langItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 14,
      gap: 14,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    langLabel: {
      fontSize: Typography.fontSizeMD,
      color: c.textPrimary,
      fontWeight: Typography.fontWeightMedium,
    },
    privacySheet: {
      flex: 1,
      backgroundColor: c.background,
      marginTop: topInset + 80,
      borderTopLeftRadius: 24,
      borderTopRightRadius: 24,
    },
    privacyHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      padding: 20,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    privacyTitle: {
      fontSize: Typography.fontSizeLG,
      fontWeight: Typography.fontWeightBold,
      color: c.textPrimary,
    },
    privacyClose: { fontSize: 20, color: c.textSecondary, padding: 4 },
    privacyBody: { padding: 24 },
    blockedRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      backgroundColor: c.surface,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: c.border,
      padding: 12,
    },
    blockedName: {
      fontSize: Typography.fontSizeMD,
      fontWeight: Typography.fontWeightSemiBold,
      color: c.textPrimary,
    },
    blockedHandle: { fontSize: Typography.fontSizeSM, color: c.textSecondary },
    unblockChip: {
      borderWidth: 1.5,
      borderColor: c.primary,
      borderRadius: 999,
      paddingVertical: 7,
      paddingHorizontal: 14,
    },
    unblockChipText: {
      color: c.primary,
      fontSize: Typography.fontSizeSM,
      fontWeight: Typography.fontWeightSemiBold,
    },
    deleteWarning: {
      flexDirection: 'row',
      gap: 12,
      alignItems: 'flex-start',
      backgroundColor: c.notification + '14',
      borderRadius: 14,
      padding: 16,
      marginBottom: 16,
    },
    deleteWarningText: {
      flex: 1,
      fontSize: Typography.fontSizeMD,
      color: c.textPrimary,
      lineHeight: 22,
    },
    deleteButton: {
      backgroundColor: c.notification,
      borderRadius: 14,
      paddingVertical: 16,
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 54,
    },
    deleteButtonDisabled: { opacity: 0.5 },
    deleteButtonText: {
      color: '#fff',
      fontSize: Typography.fontSizeMD,
      fontWeight: Typography.fontWeightSemiBold,
    },
    deleteCancelText: {
      textAlign: 'center',
      paddingVertical: 16,
      fontSize: Typography.fontSizeMD,
      color: c.textSecondary,
    },
    privacyText: {
      fontSize: Typography.fontSizeMD,
      color: c.textSecondary,
      lineHeight: 24,
    },
    editSheet: {
      flex: 1,
      backgroundColor: c.background,
      // The modal window now reaches the top of the screen, so the status bar
      // area has to be padded back in by hand.
      paddingTop: topInset,
    },
    editHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 20,
      paddingTop: 20,
      paddingBottom: 16,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
      backgroundColor: c.surface,
    },
    editTitle: {
      fontSize: Typography.fontSizeLG,
      fontWeight: Typography.fontWeightBold,
      color: c.textPrimary,
    },
    editBody: {
      padding: 24,
      // Deep tail so the last fields can still scroll clear of the keyboard —
      // the sheet has no KeyboardAvoidingView (unreliable inside a Modal).
      paddingBottom: 220,
    },
    editLabel: {
      fontSize: Typography.fontSizeXS,
      fontWeight: Typography.fontWeightSemiBold,
      color: c.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.6,
      marginBottom: 8,
    },
    editInput: {
      backgroundColor: c.surface,
      borderWidth: 1.5,
      borderColor: c.border,
      borderRadius: 14,
      paddingHorizontal: 16,
      paddingVertical: 14,
      marginBottom: 24,
      fontSize: Typography.fontSizeMD,
      color: c.textPrimary,
    },
    editBioInput: { minHeight: 88, paddingTop: 14, textAlignVertical: 'top' },
    usernameHint: {
      fontSize: Typography.fontSizeSM,
      marginTop: -18,
      marginBottom: 18,
      marginLeft: 4,
    },
    pickerBtn: {
      backgroundColor: c.surface,
      borderWidth: 1.5,
      borderColor: c.border,
      borderRadius: 14,
      paddingHorizontal: 16,
      paddingVertical: 16,
      marginBottom: 24,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    pickerValue: { fontSize: Typography.fontSizeMD, color: c.textPrimary, flex: 1 },
    pickerPlaceholder: { fontSize: Typography.fontSizeMD, color: c.textSecondary, flex: 1 },
    savePill: {
      minWidth: 80,
      paddingHorizontal: 18,
      paddingVertical: 9,
      borderRadius: 20,
      backgroundColor: c.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    savePillDisabled: { backgroundColor: c.border },
    savePillText: { color: '#fff', fontSize: Typography.fontSizeSM, fontWeight: Typography.fontWeightBold },
    editSearch: {
      marginHorizontal: 16,
      marginVertical: 12,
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
    countryName: { fontSize: Typography.fontSizeMD, color: c.textPrimary, flex: 1 },
  });
}
