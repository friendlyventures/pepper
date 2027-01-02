#import <AppKit/AppKit.h>
#import <React/RCTEventEmitter.h>

@protocol MacPhotoDeck
- (void)dragAlbum:(CGFloat)distance NS_SWIFT_UI_ACTOR;
- (void)endAlbumDrag:(BOOL)commit NS_SWIFT_UI_ACTOR;
@end

@protocol MacPhotoPicking <NSWindowDelegate>
- (void)setSettingsAvailable:(BOOL)available NS_SWIFT_UI_ACTOR;
- (void)finishQuickSwitch:(BOOL)ready NS_SWIFT_UI_ACTOR;
- (void)finishFind:(BOOL)ready NS_SWIFT_UI_ACTOR;
- (void)setNodeUpdate:(NSString *_Nonnull)title ordering:(BOOL)ordering error:(NSString *_Nonnull)error NS_SWIFT_UI_ACTOR;
- (void)finishNodeUpdate:(NSString *_Nonnull)token NS_SWIFT_UI_ACTOR;
- (void)setUpdateBlocked:(BOOL)blocked NS_SWIFT_UI_ACTOR;
- (void)pickPhotos:(NSString *_Nonnull)composer NS_SWIFT_UI_ACTOR;
- (void)preparePhotoEditor NS_SWIFT_UI_ACTOR;
- (NSView *_Nonnull)makePhotoDeck NS_SWIFT_UI_ACTOR;
- (NSView *_Nonnull)makePhotoSurface NS_SWIFT_UI_ACTOR;
- (NSView *_Nonnull)makeFlightPhoto NS_SWIFT_UI_ACTOR;
- (NSView *_Nonnull)makeClipSurface NS_SWIFT_UI_ACTOR;
- (void)clearClipPosters:(NSString *_Nonnull)account NS_SWIFT_UI_ACTOR;
- (NSView *_Nonnull)makeGifPreview NS_SWIFT_UI_ACTOR;
- (NSView *_Nonnull)makeMessageAnchor NS_SWIFT_UI_ACTOR;
- (NSView *_Nonnull)makeGifHint NS_SWIFT_UI_ACTOR;
- (void)viewerCall:(NSDictionary<NSString *, id> *_Nonnull)call
            action:(void (^_Nonnull)(NSString *_Nonnull, NSString *_Nonnull))action NS_SWIFT_UI_ACTOR;
- (void)showPhoto:(NSString *_Nonnull)gallery key:(NSString *_Nonnull)key NS_SWIFT_UI_ACTOR;
- (void)showQuotedPhoto:(NSString *_Nonnull)gallery key:(NSString *_Nonnull)key NS_SWIFT_UI_ACTOR;
- (void)dismissPhoto:(NSString *_Nonnull)gallery NS_SWIFT_UI_ACTOR;
- (void)galleryWindow:(NSString *_Nonnull)viewer keys:(NSArray<NSString *> *_Nonnull)keys NS_SWIFT_UI_ACTOR;
- (void)galleryWindowWithReply:(NSString *_Nonnull)viewer keys:(NSArray<NSString *> *_Nonnull)keys canReply:(BOOL)canReply
    NS_SWIFT_NAME(galleryWindowWithReply(_:keys:canReply:)) NS_SWIFT_UI_ACTOR;
- (void)galleryWindowWithActions:(NSString *_Nonnull)viewer keys:(NSArray<NSString *> *_Nonnull)keys canReply:(BOOL)canReply canShow:(BOOL)canShow
    NS_SWIFT_NAME(galleryWindowWithActions(_:keys:canReply:canShow:)) NS_SWIFT_UI_ACTOR;
- (void)galleryProgress:(NSString *_Nonnull)viewer key:(NSString *_Nonnull)key
                  label:(NSString *_Nonnull)label fraction:(double)fraction NS_SWIFT_UI_ACTOR;
- (void)galleryImage:(NSString *_Nonnull)viewer key:(NSString *_Nonnull)key uri:(NSString *_Nonnull)uri
                kind:(NSString *_Nonnull)kind width:(double)width height:(double)height hdrSize:(NSInteger)hdrSize NS_SWIFT_UI_ACTOR;
- (void)galleryMotion:(NSString *_Nonnull)viewer key:(NSString *_Nonnull)key still:(NSString *_Nonnull)still
               motion:(NSString *_Nonnull)motion NS_SWIFT_UI_ACTOR;
@end

@interface MacWindow : RCTEventEmitter
@property(class, nonatomic, readonly) BOOL canReadTranscript;
+ (void)trackWindow:(NSWindow *_Nonnull)window;
+ (NSView *_Nonnull)makeViewerRoute NS_SWIFT_UI_ACTOR;
+ (void)command:(NSString *_Nonnull)name;
+ (void)textPaste:(NSDictionary<NSString *, id> *_Nonnull)event;
+ (void)photoPaste:(NSDictionary<NSString *, id> *_Nonnull)event;
+ (void)photoGallery:(NSDictionary<NSString *, id> *_Nonnull)event;
+ (void)openLink:(NSURL *_Nonnull)URL;
@end
