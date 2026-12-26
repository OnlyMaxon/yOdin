import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  View,
  StyleSheet,
  TouchableOpacity,
  FlatList,
  ActivityIndicator,
} from 'react-native';
import Text from '../components/AppText';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../hooks/useTheme';
import { useAuthStore } from '../store/useAuthStore';
import { countFollowers, profileLinkSegment } from '../services/userService';
import { getUserProfile } from '../services/authService';
import { fetchUserPosts } from '../services/postService';
import { fetchUserDiscussions } from '../services/discussionService';
import { User, Post, Discussion } from '../types';
import { getRank } from '../utils/rank';
import { getFlagEmoji } from '../utils/flagEmoji';
import { useCountryName, useStoredCountryName } from '../utils/countryName';
import { formatTime } from '../utils/formatTime';
import { ColorPalette } from '../theme/colors';
import { Typography } from '../theme/typography';
import AppImage from '../components/AppImage';
import Avatar from '../components/Avatar';
import EmptyState from '../components/EmptyState';
import FollowButton from '../components/FollowButton';
import { useBlockStore } from '../store/useBlockStore';
import { shareUrl } from '../services/share';
import { shareProfileUrl } from '../config/links';
import PostDetailModal from './PostDetailModal';

export default function UserProfileScreen({ route, navigation }: any) {
  const { userId } = route.params;
  const { t } = useTranslation();
  const cName = useCountryName();
  // No code is stored next to `location`, so it is translated by name.
  const storedName = useStoredCountryName();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(colors, insets.top), [colors, insets.top]);
  const myProfile = useAuthStore((s) => s.profile);

  const [user, setUser] = useState<User | null>(null);
  const [posts, setPosts] = useState<Post[]>([]);
  const [discussions, setDiscussions] = useState<Discussion[]>([]);
  const [followers, setFollowers] = useState(0);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'posts' | 'discussions'>('posts');
  const [detailPost, setDetailPost] = useState<Post | null>(null);
  const [detailVisible, setDetailVisible] = useState(false);
  const followedAtLoad = useRef(false);

  const blockedByMe = useBlockStore((st) => st.blocked.includes(userId));
  // The other direction, which this screen used to ignore entirely. `blockedBy`
  // was read nowhere outside useWithoutBlocked, so lists hid a blocker's content
  // while their profile served all of it: their posts, their questions, their
  // whole history. Reachable from an old notification, a mention, a shared
  // yodin.app/u/ link, or a mutual's follower list.
  //
  // Terms of Use §5 and the privacy policy both say the two of you stop seeing
  // each other's content, so the content goes. The header stays: you have to be
  // able to see whose profile you landed on, and the same name, handle, bio and
  // avatar are already public on the share page for anyone at all.
  const blockedMe = useBlockStore((st) => st.blockedBy.includes(userId));
  const blockAction = useBlockStore((st) => st.block);
  const unblockAction = useBlockStore((st) => st.unblock);

  const isMe = myProfile?.uid === userId;

  // Blocking is destructive enough to deserve a confirmation, and the
  // consequences are not obvious — so they are spelled out, not implied.
  async function handleShare() {
    if (!user) return;
    const segment = await profileLinkSegment(userId, user.username);
    const name = `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim();
    shareUrl(shareProfileUrl(segment), t('share.profile', { name }));
  }

  function confirmBlock() {
    Alert.alert(
      t('block.confirmTitle', { name: user?.firstName ?? '' }),
      t('block.confirmMessage'),
      [
        { text: t('block.cancel'), style: 'cancel' },
        {
          text: t('block.block'),
          style: 'destructive',
          onPress: async () => {
            if (!myProfile?.uid) return;
            try {
              await blockAction(myProfile.uid, userId);
            } catch {
              Alert.alert(t('block.failedTitle'), t('block.failed'));
            }
          },
        },
      ],
    );
  }

  async function handleUnblock() {
    if (!myProfile?.uid) return;
    try {
      await unblockAction(myProfile.uid, userId);
    } catch {
      Alert.alert(t('block.failedTitle'), t('block.failed'));
    }
  }

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      // Each fetch is independent: a foreign user's discussions/posts may live in
      // another region, which the security rules deny — that must not crash the
      // whole profile, so we swallow per-query failures and fall back to empties.
      const [u, p, d, fc] = await Promise.all([
        getUserProfile(userId).catch(() => null),
        fetchUserPosts(userId).catch(() => []),
        fetchUserDiscussions(userId).catch(() => []),
        countFollowers(userId).catch(() => 0),
      ]);
      if (!active) return;
      setUser(u);
      setPosts(p);
      setDiscussions(d);
      setFollowers(fc);
      followedAtLoad.current = myProfile?.following?.includes(userId) ?? false;
      setLoading(false);
    })();
    return () => { active = false; };
  }, [userId]);

  // Keep the follower count live as the viewer follows/unfollows this user.
  const iFollow = myProfile?.following?.includes(userId) ?? false;
  const displayedFollowers = followers + ((iFollow ? 1 : 0) - (followedAtLoad.current ? 1 : 0));
  const followingCount = user?.following?.length ?? 0;

  function openPostDetail(post: Post) {
    setDetailPost(post);
    setDetailVisible(true);
  }

  function renderPost({ item }: { item: Post }) {
    return (
      <TouchableOpacity style={styles.card} activeOpacity={0.85} onPress={() => openPostDetail(item)}>
        {item.imageURLs && item.imageURLs.length > 0 ? (
          <AppImage source={{ uri: item.imageURLs[0] }} style={styles.postImage} contentFit="cover" />
        ) : null}
        <Text style={styles.cardTitle} numberOfLines={1}>{item.title}</Text>
        <Text style={styles.cardDesc} numberOfLines={2}>{item.description}</Text>
        <View style={styles.metaRow}>
          <Ionicons name="heart-outline" size={14} color={colors.textSecondary} />
          <Text style={styles.metaMuted}>{item.likes?.length ?? 0}</Text>
          <Ionicons name="chatbubble-outline" size={13} color={colors.textSecondary} style={{ marginLeft: 12 }} />
          <Text style={styles.metaMuted}>{item.commentCount ?? 0}</Text>
          <Text style={styles.metaTime}>{formatTime(item.createdAt, t)}</Text>
        </View>
      </TouchableOpacity>
    );
  }

  function renderDiscussion({ item }: { item: Discussion }) {
    const isAnswered = !!item.acceptedReplyId;
    return (
      <TouchableOpacity
        style={[styles.card, isAnswered && styles.cardAnswered]}
        activeOpacity={0.85}
        onPress={() => navigation.navigate('DiscussionDetail', { discussionId: item.id, question: item.question })}
      >
        {isAnswered && (
          <View style={styles.answeredRow}>
            <Ionicons name="checkmark-circle" size={13} color={colors.success} />
            <Text style={styles.answeredText}>{t('discussion.acceptedAnswer')}</Text>
          </View>
        )}
        <Text style={styles.cardQuestion}>{item.question}</Text>
        <View style={styles.cardMetaRow}>
          <Text style={styles.cardMeta}>{t('feed.replies', { count: item.replyCount })}</Text>
          <Text style={styles.metaTime}>{formatTime(item.createdAt, t)}</Text>
        </View>
      </TouchableOpacity>
    );
  }

  const data: (Post | Discussion)[] = tab === 'posts' ? posts : discussions;
  const flag = user?.countryCode ? getFlagEmoji(user.countryCode) : '🌐';
  const points = user?.points ?? 0;

  return (
    <View style={styles.container}>
      <View style={styles.topBar}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backBtn}>
          <Ionicons name="chevron-back" size={22} color="#fff" />
        </TouchableOpacity>
        <Text style={styles.topTitle} numberOfLines={1}>
          {user ? `${user.firstName} ${user.lastName}` : ''}
        </Text>
        <View style={{ width: 24 }} />
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} size="large" />
        </View>
      ) : !user ? (
        <View style={styles.center}>
          <Text style={styles.emptyText}>{t('errors.generic')}</Text>
        </View>
      ) : (
        <>
          <View style={styles.header}>
            <View style={styles.profileRow}>
              <Avatar
                photoURL={user.photoURL}
                name={`${user.firstName} ${user.lastName}`}
                size={72}
                style={{ marginRight: 20 }}
              />
              <View style={styles.stats}>
                <View style={styles.statItem}>
                  <Text style={styles.statNum}>{posts.length}</Text>
                  <Text style={styles.statLabel}>{t('profile.posts')}</Text>
                </View>
                <TouchableOpacity
                  style={styles.statItem}
                  activeOpacity={0.7}
                  onPress={() => navigation.push('FollowList', { userId, initialTab: 'followers' })}
                >
                  <Text style={styles.statNum}>{Math.max(0, displayedFollowers)}</Text>
                  <Text style={styles.statLabel}>{t('profile.followers')}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.statItem}
                  activeOpacity={0.7}
                  onPress={() => navigation.push('FollowList', { userId, initialTab: 'following' })}
                >
                  <Text style={styles.statNum}>{followingCount}</Text>
                  <Text style={styles.statLabel}>{t('profile.followingCount')}</Text>
                </TouchableOpacity>
              </View>
            </View>

            <Text style={styles.name}>{user.firstName} {user.lastName}</Text>
            {user.username ? <Text style={styles.handle}>@{user.username}</Text> : null}
            <Text style={styles.nationality}>{flag}  {cName(user.countryCode, user.nationality)}</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 2 }}>
              <Ionicons name="location-sharp" size={13} color={colors.textSecondary} style={{ marginRight: 4 }} />
              <Text style={styles.location}>{storedName(user.location)}</Text>
            </View>
            {user.bio ? <Text userContent style={styles.bio}>{user.bio}</Text> : null}
            <View style={styles.rankRow}>
              <View style={styles.rankBadge}>
                <Ionicons name="ribbon" size={12} color={colors.secondaryText} />
                <Text style={styles.rankBadgeText}>{t(`rank.${getRank(points)}`)}</Text>
              </View>
              <Text style={styles.rankPoints}>{t('rank.points', { count: points })}</Text>
            </View>

            {!isMe && (
              <View style={styles.followRow}>
                {blockedByMe ? (
                  <TouchableOpacity style={styles.unblockButton} onPress={handleUnblock}>
                    <Ionicons name="lock-open-outline" size={16} color={colors.primary} />
                    <Text style={styles.unblockText}>{t('block.unblock')}</Text>
                  </TouchableOpacity>
                ) : (
                  <>
                    {/* No Follow when they blocked you: their content is hidden
                        from you either way, onBlockCreated has already severed
                        the follow, and onUserFollowed withholds the notice — so
                        the button would write to your own `following` array and
                        do nothing else. Blocking back and sharing still make
                        sense and stay. */}
                    {!blockedMe && <FollowButton targetUid={userId} large />}
                    <TouchableOpacity
                      style={styles.moreButton}
                      onPress={handleShare}
                      accessibilityLabel={t('share.action')}
                    >
                      <Ionicons name="share-outline" size={18} color={colors.textSecondary} />
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.moreButton}
                      onPress={confirmBlock}
                      accessibilityLabel={t('block.block')}
                    >
                      <Ionicons name="ellipsis-horizontal" size={18} color={colors.textSecondary} />
                    </TouchableOpacity>
                  </>
                )}
              </View>
            )}
          </View>

          <View style={styles.tabs}>
            <TouchableOpacity style={[styles.tab, tab === 'posts' && styles.tabActive]} onPress={() => setTab('posts')}>
              <Text style={[styles.tabText, tab === 'posts' && styles.tabTextActive]}>{t('profile.posts')}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.tab, tab === 'discussions' && styles.tabActive]} onPress={() => setTab('discussions')}>
              <Text style={[styles.tabText, tab === 'discussions' && styles.tabTextActive]}>{t('profile.discussions')}</Text>
            </TouchableOpacity>
          </View>

          {blockedByMe || blockedMe ? (
            <View style={styles.blockedBox}>
              <Ionicons name="hand-left-outline" size={32} color={colors.textSecondary} />
              <Text style={styles.blockedTitle}>
                {blockedByMe ? t('block.blockedTitle') : t('block.blockedByTitle')}
              </Text>
              <Text style={styles.blockedText}>
                {blockedByMe ? t('block.blockedExplainer') : t('block.blockedByExplainer')}
              </Text>
            </View>
          ) : (
          <FlatList
            data={data}
            keyExtractor={(item) => item.id}
            renderItem={({ item }) =>
              tab === 'posts' ? renderPost({ item: item as Post }) : renderDiscussion({ item: item as Discussion })
            }
            contentContainerStyle={data.length === 0 ? styles.center : { padding: 16, gap: 12, paddingBottom: 96 }}
            ListEmptyComponent={
              <EmptyState
                icon={tab === 'posts' ? 'document-text-outline' : 'chatbubbles-outline'}
                text={tab === 'posts' ? t('profile.noPosts') : t('profile.noDiscussions')}
                topOffset={60}
              />
            }
          />
          )}
        </>
      )}

      <PostDetailModal
        visible={detailVisible}
        postId={detailPost?.id ?? null}
        fallbackPost={detailPost}
        onClose={() => setDetailVisible(false)}
        onOpenProfile={(uid) => {
          setDetailVisible(false);
          setTimeout(() => navigation.push('UserProfile', { userId: uid }), 250);
        }}
      />
    </View>
  );
}

function makeStyles(c: ColorPalette, topInset: number) {
  return StyleSheet.create({
    moreButton: {
      width: 44,
      height: 44,
      borderRadius: 22,
      borderWidth: 1,
      borderColor: c.border,
      alignItems: 'center',
      justifyContent: 'center',
      marginLeft: 10,
    },
    unblockButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      borderWidth: 1.5,
      borderColor: c.primary,
      borderRadius: 14,
      paddingVertical: 12,
      paddingHorizontal: 20,
    },
    unblockText: { color: c.primary, fontWeight: '600' },
    blockedBox: { alignItems: 'center', gap: 10, padding: 32, paddingTop: 56 },
    blockedTitle: { fontSize: 17, fontWeight: '600', color: c.textPrimary, textAlign: 'center' },
    blockedText: { fontSize: 14, color: c.textSecondary, textAlign: 'center', lineHeight: 20 },
    container: { flex: 1, backgroundColor: c.background },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingTop: topInset + 12,
      paddingBottom: 14,
      backgroundColor: c.primary,
    },
    backBtn: {
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: 'rgba(255,255,255,0.18)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    topTitle: { flex: 1, textAlign: 'center', fontSize: Typography.fontSizeLG, fontWeight: Typography.fontWeightBold, color: '#fff' },
    center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
    header: {
      paddingHorizontal: 20,
      paddingVertical: 16,
      backgroundColor: c.surface,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    profileRow: { flexDirection: 'row', alignItems: 'center' },
    stats: { flex: 1, flexDirection: 'row', justifyContent: 'space-around' },
    statItem: { alignItems: 'center' },
    statNum: { fontSize: Typography.fontSizeLG, fontWeight: Typography.fontWeightBold, color: c.textPrimary },
    statLabel: { fontSize: Typography.fontSizeXS, color: c.textSecondary, marginTop: 2 },
    name: { fontSize: Typography.fontSizeLG, fontWeight: Typography.fontWeightBold, color: c.textPrimary, marginTop: 14 },
    nationality: { fontSize: Typography.fontSizeSM, color: c.textSecondary, marginTop: 2 },
    location: { fontSize: Typography.fontSizeSM, color: c.textSecondary },
    handle: { fontSize: Typography.fontSizeSM, color: c.primary, fontWeight: Typography.fontWeightMedium, marginTop: 4 },
    bio: { fontSize: Typography.fontSizeSM, color: c.textPrimary, lineHeight: 20, marginTop: 8 },
    rankRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
    rankBadge: {
      flexDirection: 'row', alignItems: 'center', gap: 4,
      backgroundColor: c.primaryLight, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10,
    },
    rankBadgeText: { fontSize: Typography.fontSizeXS, fontWeight: Typography.fontWeightSemiBold, color: c.secondaryText },
    rankPoints: { fontSize: Typography.fontSizeXS, color: c.textSecondary },
    followRow: { marginTop: 16, flexDirection: 'row', alignItems: 'center' },
    tabs: { flexDirection: 'row', backgroundColor: c.surface, borderBottomWidth: 1, borderBottomColor: c.border },
    tab: { flex: 1, paddingVertical: 14, alignItems: 'center', borderBottomWidth: 2, borderBottomColor: 'transparent' },
    tabActive: { borderBottomColor: c.primary },
    tabText: { fontSize: Typography.fontSizeSM, fontWeight: Typography.fontWeightMedium, color: c.textSecondary },
    tabTextActive: { color: c.primary, fontWeight: Typography.fontWeightSemiBold },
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
    cardTitle: { fontSize: Typography.fontSizeMD, fontWeight: Typography.fontWeightSemiBold, color: c.textPrimary, marginBottom: 4 },
    cardDesc: { fontSize: Typography.fontSizeSM, color: c.textSecondary, lineHeight: 20 },
    postImage: { width: '100%', height: 140, borderRadius: 10, marginBottom: 10, backgroundColor: c.background },
    metaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 10 },
    metaMuted: { fontSize: Typography.fontSizeXS, color: c.textSecondary },
    metaTime: { fontSize: Typography.fontSizeXS, color: c.textSecondary, marginLeft: 'auto' },
    cardAnswered: { borderWidth: 1.5, borderColor: c.success, backgroundColor: c.successTint },
    answeredRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 6 },
    answeredText: { fontSize: Typography.fontSizeXS, color: c.success, fontWeight: Typography.fontWeightSemiBold },
    cardQuestion: { fontSize: Typography.fontSizeMD, color: c.textPrimary, lineHeight: 22, marginBottom: 6 },
    cardMetaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    cardMeta: { fontSize: Typography.fontSizeSM, color: c.primary },
    emptyText: { fontSize: Typography.fontSizeMD, color: c.textSecondary },
  });
}