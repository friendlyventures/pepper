void securityFixtures(void) {
    // ruleid: pepper.objc.trust-override
    [NSURLCredential credentialForTrust:trust];
    // ruleid: pepper.objc.keychain-access
    id access = kSecAttrAccessibleAlwaysThisDeviceOnly;
    // ok: pepper.objc.keychain-access
    id locked = kSecAttrAccessibleWhenUnlocked;
    // ruleid: pepper.objc.process-launch
    system(command);
    // ruleid: pepper.objc.unsafe-copy
    strcpy(buffer, value);
    // ok: pepper.objc.unsafe-copy
    snprintf(buffer, size, "%s", value);
}
