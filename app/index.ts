// M365-3: the app's entry. expo-router's own entry stays the app; the call under it is the code that must also run
// in a JS context that draws nothing — Android wakes one for a notification button pressed while the app is closed,
// and none of the router's screens (the root layout included) is evaluated there.
// Keep this file tiny: it runs on every launch before any screen, and nothing in it may throw.
import 'expo-router/entry';

import { installContactActions } from './src/lib/contactActions';

installContactActions();
