#import <AppKit/AppKit.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTViewManager.h>

@interface RCT_EXTERN_MODULE(MessageMenu, NSObject)
RCT_EXTERN_METHOD(show:(NSDictionary *)options resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(confirmSelection:(NSDictionary *)options resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
@end

// AppKit owns anchoring, keyboard navigation and dismissal. The first item
// of a pull-down button is its face and isn't listed in the opened menu.
@interface PepperNewsMenu : NSPopUpButton
@property(nonatomic, copy) NSDictionary *channelOptions;
@property(nonatomic, copy) RCTDirectEventBlock onUnsubscribe;
@end

@implementation PepperNewsMenu
- (void)setChannelOptions:(NSDictionary *)options {
    _channelOptions = [options copy];
    self.accessibilityLabel = options[@"label"];
    self.toolTip = options[@"label"];
    [self removeAllItems];
    if (!options) return;
    [self addItemWithTitle:@""];
    self.itemArray.firstObject.image = [NSImage imageWithSystemSymbolName:@"ellipsis" accessibilityDescription:nil];
    [self addItemWithTitle:options[@"action"]];
}

- (void)confirmUnsubscribe:(id)sender {
    NSWindow *window = self.window;
    if (!window || window.attachedSheet || !self.onUnsubscribe) return;
    NSAlert *alert = [NSAlert new];
    alert.messageText = self.channelOptions[@"title"];
    alert.informativeText = self.channelOptions[@"detail"];
    NSButton *action = [alert addButtonWithTitle:self.channelOptions[@"action"]];
    action.hasDestructiveAction = YES;
    action.keyEquivalent = @"";
    [alert addButtonWithTitle:self.channelOptions[@"cancel"]].keyEquivalent = @"\e";
    [alert beginSheetModalForWindow:window completionHandler:^(NSModalResponse response) {
        if (response == NSAlertFirstButtonReturn && self.window == window && self.onUnsubscribe) {
            self.onUnsubscribe(@{});
        }
    }];
}
@end

@interface PepperNewsMenuManager : RCTViewManager
@end

@implementation PepperNewsMenuManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(channelOptions, NSDictionary)
RCT_EXPORT_VIEW_PROPERTY(contentTintColor, UIColor)
RCT_EXPORT_VIEW_PROPERTY(onUnsubscribe, RCTDirectEventBlock)
- (NSView *)view {
    PepperNewsMenu *button = [[PepperNewsMenu alloc] initWithFrame:NSZeroRect pullsDown:YES];
    button.bordered = NO;
    button.imagePosition = NSImageOnly;
    [(NSPopUpButtonCell *)button.cell setArrowPosition:NSPopUpNoArrow];
    button.target = button;
    button.action = @selector(confirmUnsubscribe:);
    return button;
}
@end
