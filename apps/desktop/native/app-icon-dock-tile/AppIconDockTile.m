// Draws the chosen app icon on the pinned Dock tile while Skills Desktop is
// closed. macOS loads this bundle into a process of the Dock, not of the app.
// It reads one user default and one image, and does nothing else. Keep it that
// small: it is the only code of this app that runs in a system process.
#import <AppKit/AppKit.h>

@interface AppIconDockTile : NSObject <NSDockTilePlugIn>
@property(strong) NSDockTile *tile;
@end

@implementation AppIconDockTile

- (void)setDockTile:(NSDockTile *)tile {
  self.tile = tile;
  NSDistributedNotificationCenter *center =
      NSDistributedNotificationCenter.defaultCenter;
  [center removeObserver:self];
  // nil: the user removed the app from the Dock.
  if (tile == nil) return;
  // Posted by applyAppIcon() in src/main/services/appIcon.ts.
  [center addObserver:self
             selector:@selector(refresh)
                 name:@"io.laststance.skills-desktop.appIconChanged"
               object:nil
   suspensionBehavior:NSNotificationSuspensionBehaviorDeliverImmediately];
  [self refresh];
}

- (void)refresh {
  CFStringRef appId = CFSTR("io.laststance.skills-desktop");
  // This process caches the value, so read it again from the disk.
  CFPreferencesAppSynchronize(appId);
  id icon = CFBridgingRelease(
      CFPreferencesCopyAppValue(CFSTR("appIconId"), appId));
  // <app>/Contents/PlugIns/AppIcon.docktileplugin -> <app>/Contents
  NSURL *contents = [[[NSBundle bundleForClass:self.class].bundleURL
      URLByDeletingLastPathComponent] URLByDeletingLastPathComponent];
  NSImage *image = nil;
  // Only a plain id, so the value can never point outside app-icons.
  if ([icon isKindOfClass:NSString.class] &&
      [icon rangeOfString:@"^[a-z0-9_]+$" options:NSRegularExpressionSearch]
              .location != NSNotFound) {
    NSString *path =
        [NSString stringWithFormat:@"Resources/app-icons/%@.png", icon];
    image = [[NSImage alloc]
        initWithContentsOfURL:[contents URLByAppendingPathComponent:path]];
  }
  // No view: the Dock draws the icon of the app bundle.
  self.tile.contentView = image ? [NSImageView imageViewWithImage:image] : nil;
  [self.tile display];
}

@end
