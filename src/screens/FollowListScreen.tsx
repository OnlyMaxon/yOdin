import React, { useEffect, useState, useMemo } from 'react';
import {
  View,
  StyleSheet,
  TouchableOpacity,
  FlatList,
  ActivityIndicator,
} from 'react-native';
import Text from '../components/AppText';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import Avatar from '../components/Avatar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../hooks/useTheme';
import { fetchFollowers, fetchFollowing } from '../services/userService';
import { User } from '../types';
import { getFlagEmoji } from '../utils/flagEmoji';
import { useCountryName } from '../utils/countryName';
import { ColorPalette } from '../theme/colors';
import { Typography } from '../theme/typography';
import EmptyState from '../components/EmptyState';
import FollowButton from '../components/FollowButton';

type Tab = 'followers' | 'following';

export default function FollowListScreen({ route, navigation }: any) {
  const { userId, initialTab } = route.params as { userId: string; initialTab: Tab };
  const { t } = useTranslation();
  const cName = useCountryName();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(colors, insets.top), [colors, insets.top]);

  const [tab, setTab] = useState<Tab>(initialTab ?? 'followers');
  const [followers, setFollowers] = useState<User[] | null>(null);
  const [following, setFollowing] = useState<User[] | null>(null);

  // A different profile means both cached sides belong to somebody else. Declared
  // before the loader so the reset lands first when `userId` changes.
  useEffect(() => {
    setFollowers(null);
    setFollowing(null);
  }, [userId]);

  // Only the side being looked at. Both used to load on mount, in full and in
  // parallel, so opening "followers" also paid for every account the user
  // follows — twice the reads for a screen that shows one list at a time. Each
  // side is fetched once and kept, so switching tabs back and forth is free.
  useEffect(() => {
    if (tab === 'followers' ? followers !== null : following !== null) return;
    let active = true;
    (async () => {
      const rows = await (tab === 'followers'
        ? fetchFollowers(userId)
        : fetchFollowing(userId)
      ).catch(() => []);
      if (!active) return;
      if (tab === 'followers') setFollowers(rows);
      else setFollowing(rows);
    })();
    return () => { active = false; };
  }, [userId, tab, followers, following]);

  const data = tab === 'followers' ? followers : following;
  const loading = data === null;

  function renderRow({ item }: { item: User }) {
    return (
      <TouchableOpacity
        style={styles.row}
        activeOpacity={0.7}
        onPress={() => navigation.push('UserProfile', { userId: item.uid })}
      >
        <Avatar photoURL={item.photoURL} name={`${item.firstName} ${item.lastName}`} size={48} />
        <View style={styles.info}>
          <Text style={styles.name} numberOfLines={1}>{item.firstName} {item.lastName}</Text>
          <Text style={styles.meta} numberOfLines={1}>
            {getFlagEmoji(item.countryCode)}  {cName(item.countryCode, item.nationality)}
          </Text>
        </View>
        <FollowButton targetUid={item.uid} />
      </TouchableOpacity>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.topBar}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backBtn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <Ionicons name="arrow-back" size={24} color={colors.textPrimary} />
        </TouchableOpacity>
        <View style={{ width: 24 }} />
        <View style={{ width: 24 }} />
      </View>

      <View style={styles.tabs}>
        <TouchableOpacity style={[styles.tab, tab === 'followers' && styles.tabActive]} onPress={() => setTab('followers')}>
          <Text style={[styles.tabText, tab === 'followers' && styles.tabTextActive]}>
            {t('profile.followers')}{followers ? `  ${followers.length}` : ''}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.tab, tab === 'following' && styles.tabActive]} onPress={() => setTab('following')}>
          <Text style={[styles.tabText, tab === 'following' && styles.tabTextActive]}>
            {t('profile.followingCount')}{following ? `  ${following.length}` : ''}
          </Text>
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} size="large" />
        </View>
      ) : (
        <FlatList
          data={data}
          keyExtractor={(item) => item.uid}
          renderItem={renderRow}
          contentContainerStyle={data.length === 0 ? styles.center : { paddingVertical: 8 }}
          ListEmptyComponent={
            <EmptyState
              icon="people-outline"
              text={tab === 'followers' ? t('profile.noFollowers') : t('profile.noFollowing')}
              topOffset={60}
            />
          }
        />
      )}
    </View>
  );
}

function makeStyles(c: ColorPalette, topInset: number) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingTop: topInset + 12,
      paddingBottom: 12,
      backgroundColor: c.surface,
    },
    backBtn: { padding: 2 },
    tabs: {
      flexDirection: 'row',
      backgroundColor: c.surface,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    tab: { flex: 1, paddingVertical: 14, alignItems: 'center', borderBottomWidth: 2, borderBottomColor: 'transparent' },
    tabActive: { borderBottomColor: c.primary },
    tabText: { fontSize: Typography.fontSizeSM, fontWeight: Typography.fontWeightMedium, color: c.textSecondary },
    tabTextActive: { color: c.primary, fontWeight: Typography.fontWeightSemiBold },
    center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingVertical: 10,
      gap: 12,
    },
    info: { flex: 1 },
    name: { fontSize: Typography.fontSizeMD, fontWeight: Typography.fontWeightSemiBold, color: c.textPrimary },
    meta: { fontSize: Typography.fontSizeSM, color: c.textSecondary, marginTop: 2 },
  });
}