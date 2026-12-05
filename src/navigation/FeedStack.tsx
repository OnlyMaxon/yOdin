import React from 'react';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import FeedScreen from '../screens/FeedScreen';
import UserProfileScreen from '../screens/UserProfileScreen';
import DiscussionDetailScreen from '../screens/DiscussionDetailScreen';
import FollowListScreen from '../screens/FollowListScreen';
import PostDetailScreen from '../screens/PostDetailScreen';

export type FeedStackParamList = {
  FeedHome: undefined;
  UserProfile: { userId: string };
  DiscussionDetail: { discussionId: string; question: string };
  FollowList: { userId: string; initialTab: 'followers' | 'following' };
  // Only reached by a shared link (yodin.app/p/<id>); the feed itself opens a
  // post in a modal rather than pushing a screen.
  PostDetail: { postId: string };
};

const Stack = createNativeStackNavigator<FeedStackParamList>();

export default function FeedStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="FeedHome" component={FeedScreen} />
      <Stack.Screen name="UserProfile" component={UserProfileScreen} />
      <Stack.Screen name="DiscussionDetail" component={DiscussionDetailScreen} />
      <Stack.Screen name="FollowList" component={FollowListScreen} />
      <Stack.Screen name="PostDetail" component={PostDetailScreen} />
    </Stack.Navigator>
  );
}
