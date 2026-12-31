// Gives an app the icon that Finder shows. Electron has no function for that. The
// app loads this file into its main process. While an icon is set,
// `codesign --verify --deep --strict` fails; SECURITY.md says why that is fine.
#import <AppKit/AppKit.h>
#import <node_api.h>

// Reads a string argument, or nil for null and for every other type.
static NSString *stringArgument(napi_env env, napi_value value) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, NULL, 0, &length) != napi_ok)
    return nil;
  NSMutableData *bytes = [NSMutableData dataWithLength:length + 1];
  napi_get_value_string_utf8(env, value, bytes.mutableBytes, length + 1,
                             &length);
  return [NSString stringWithUTF8String:bytes.bytes];
}

// setFinderIcon(appPath: string, imagePath: string | null): boolean
// null removes the icon again. false: macOS did not allow it, or no such image.
static napi_value setFinderIcon(napi_env env, napi_callback_info info) {
  size_t count = 2;
  napi_value arguments[2];
  napi_get_cb_info(env, info, &count, arguments, NULL, NULL);
  bool done = false;
  @autoreleasepool {
    NSString *app = count > 0 ? stringArgument(env, arguments[0]) : nil;
    NSString *imagePath = count > 1 ? stringArgument(env, arguments[1]) : nil;
    NSImage *image =
        imagePath ? [[NSImage alloc] initWithContentsOfFile:imagePath] : nil;
    // An image that cannot be read must not remove the icon.
    if (app != nil && (imagePath == nil || image != nil))
      done = [NSWorkspace.sharedWorkspace setIcon:image forFile:app options:0];
  }
  napi_value result;
  napi_get_boolean(env, done, &result);
  return result;
}

NAPI_MODULE_INIT() {
  napi_value function;
  napi_create_function(env, "setFinderIcon", NAPI_AUTO_LENGTH, setFinderIcon,
                       NULL, &function);
  napi_set_named_property(env, exports, "setFinderIcon", function);
  return exports;
}
