#import <AppKit/AppKit.h>
#import <React/RCTViewManager.h>

// RN macOS 0.83.2 installs an NSSecureTextFieldCell on an ordinary NSTextField.
// AppKit requires a real NSSecureTextField when the secure editor takes focus.
@interface RegistrationPassword : NSSecureTextField <NSTextFieldDelegate>
@property(nonatomic, copy) RCTDirectEventBlock onPasswordChange;
@property(nonatomic, copy) RCTDirectEventBlock onPasswordSubmit;
@end

@implementation RegistrationPassword

- (instancetype)initWithFrame:(NSRect)frame {
    if ((self = [super initWithFrame:frame])) {
        self.bordered = NO;
        self.drawsBackground = NO;
        self.focusRingType = NSFocusRingTypeNone;
        self.font = [NSFont systemFontOfSize:13];
        self.placeholderString = @"Registration password";
        self.accessibilityLabel = self.placeholderString;
        self.delegate = self;
        self.target = self;
        self.action = @selector(submit:);
    }
    return self;
}

- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    if (!self.window) {
        self.stringValue = @"";
        return;
    }
    // Wait for the React mount to finish applying the field's frame and enabled state.
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self.enabled) [self.window makeFirstResponder:self];
    });
}

- (void)controlTextDidChange:(NSNotification *)notification {
    if (self.onPasswordChange) self.onPasswordChange(@{@"text": self.stringValue});
}

- (void)submit:(id)sender {
    if (self.onPasswordSubmit) self.onPasswordSubmit(@{});
}

@end

@interface PepperRegistrationPasswordManager : RCTViewManager
@end

@implementation PepperRegistrationPasswordManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(enabled, BOOL)
RCT_EXPORT_VIEW_PROPERTY(textColor, UIColor)
RCT_EXPORT_VIEW_PROPERTY(onPasswordChange, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onPasswordSubmit, RCTDirectEventBlock)

- (NSView *)view { return [RegistrationPassword new]; }
@end
