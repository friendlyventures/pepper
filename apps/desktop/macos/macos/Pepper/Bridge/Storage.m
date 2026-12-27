#import <React/RCTBridgeModule.h>
#import <CommonCrypto/CommonDigest.h>
#import <Security/Security.h>
#import <sqlite3.h>
#import <fcntl.h>
#import <limits.h>
#import <stdlib.h>
#import <sys/stat.h>
#import <unistd.h>

// Blocking calls return JSON-compatible results. Never include SQL, bound
// values, key names, or credentials in an exception that could be logged.
static NSDictionary *success(id value) {
  return @{@"value": value ?: NSNull.null};
}

static NSDictionary *failure(NSString *operation, int code) {
  return @{@"error": [NSString stringWithFormat:@"%@ failed (%d)", operation, code]};
}

@interface PepperStorage : NSObject <RCTBridgeModule>
@end

@implementation PepperStorage {
  sqlite3 *_db;
}

RCT_EXPORT_MODULE(PepperStorage)

+ (BOOL)requiresMainQueueSetup { return NO; }

- (void)dealloc {
  if (_db) sqlite3_close_v2(_db);
}

// One connection per JS runtime. No asynchronous calls can interleave between
// BEGIN and COMMIT in the shared mailbox's synchronous transaction callbacks.
RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(openMailbox) {
  if (_db) return success(nil);
  NSFileManager *files = NSFileManager.defaultManager;
  NSURL *support = [files URLForDirectory:NSApplicationSupportDirectory inDomain:NSUserDomainMask
                        appropriateForURL:nil create:YES error:nil];
  // Foundation can shorten /private/tmp back to /tmp after resolving links.
  // Resolve only the system parent so SQLite can still reject links below it.
  char path[PATH_MAX];
  if (!support || !realpath(support.fileSystemRepresentation, path)) {
    return failure(@"Resolve Application Support", SQLITE_CANTOPEN);
  }
  support = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:YES relativeToURL:nil];
  NSURL *folder = [support URLByAppendingPathComponent:NSBundle.mainBundle.bundleIdentifier isDirectory:YES];
  if (!folder || ![files createDirectoryAtURL:folder withIntermediateDirectories:YES
                                  attributes:@{NSFilePosixPermissions: @0700} error:nil]) {
    return failure(@"Create mailbox directory", SQLITE_CANTOPEN);
  }
  int dir = open(folder.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (dir < 0) return failure(@"Open mailbox directory", SQLITE_CANTOPEN);
  int file = -1;
  if (fchmod(dir, 0700) == 0) {
    file = openat(dir, "passkey-mailbox.db", O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0600);
  }
  close(dir);
  if (file < 0) return failure(@"Open mailbox file", SQLITE_CANTOPEN);
  int permissions = fchmod(file, 0600);
  close(file);
  if (permissions != 0) return failure(@"Protect mailbox file", SQLITE_PERM);

  NSURL *url = [folder URLByAppendingPathComponent:@"passkey-mailbox.db"];
  int rc = sqlite3_open_v2(url.fileSystemRepresentation, &_db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_NOFOLLOW, NULL);
  if (rc == SQLITE_OK) rc = sqlite3_busy_timeout(_db, 2000);
  if (rc != SQLITE_OK) {
    sqlite3_close_v2(_db);
    _db = NULL;
    return failure(@"Open mailbox", rc);
  }
  return success(nil);
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(exec:(NSString *)sql) {
  if (!_db || !sql) return failure(@"Execute mailbox SQL", SQLITE_MISUSE);
  int rc = sqlite3_exec(_db, sql.UTF8String, NULL, NULL, NULL);
  return rc == SQLITE_OK ? success(nil) : failure(@"Execute mailbox SQL", rc);
}

static int bindValue(sqlite3_stmt *stmt, int index, id value) {
  if (value == NSNull.null) return sqlite3_bind_null(stmt, index);
  if ([value isKindOfClass:NSString.class]) {
    return sqlite3_bind_text64(stmt, index, [value UTF8String], [value lengthOfBytesUsingEncoding:NSUTF8StringEncoding],
                               SQLITE_TRANSIENT, SQLITE_UTF8);
  }
  if ([value isKindOfClass:NSNumber.class]) {
    if ([value doubleValue] == [value longLongValue]) return sqlite3_bind_int64(stmt, index, [value longLongValue]);
    return sqlite3_bind_double(stmt, index, [value doubleValue]);
  }
  return SQLITE_MISMATCH;
}

static id readColumn(sqlite3_stmt *stmt, int i) {
  switch (sqlite3_column_type(stmt, i)) {
    case SQLITE_NULL: return NSNull.null;
    case SQLITE_INTEGER: return @(sqlite3_column_int64(stmt, i));
    case SQLITE_FLOAT: return @(sqlite3_column_double(stmt, i));
    case SQLITE_TEXT: {
      const unsigned char *bytes = sqlite3_column_text(stmt, i);
      if (!bytes) return nil;
      return [[NSString alloc] initWithBytes:bytes length:sqlite3_column_bytes(stmt, i) encoding:NSUTF8StringEncoding];
    }
    default: return nil;
  }
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(query:(NSString *)sql args:(NSArray *)args) {
  if (!_db || !sql) return failure(@"Query mailbox", SQLITE_MISUSE);
  sqlite3_stmt *stmt = NULL;
  int rc = sqlite3_prepare_v2(_db, sql.UTF8String, -1, &stmt, NULL);
  if (rc != SQLITE_OK || !stmt) return failure(@"Prepare mailbox query", rc);
  @try {
    int count = sqlite3_bind_parameter_count(stmt);
    if ((NSUInteger)count != args.count) return failure(@"Bind mailbox query", SQLITE_RANGE);
    for (int i = 0; i < count; ++i) {
      rc = bindValue(stmt, i + 1, args[i]);
      if (rc != SQLITE_OK) return failure(@"Bind mailbox query", rc);
    }
    NSMutableArray *rows = [NSMutableArray array];
    while ((rc = sqlite3_step(stmt)) == SQLITE_ROW) {
      NSMutableDictionary *row = [NSMutableDictionary dictionary];
      for (int i = 0; i < sqlite3_column_count(stmt); ++i) {
        const char *name = sqlite3_column_name(stmt, i);
        id value = readColumn(stmt, i);
        if (!name || !value) return failure(@"Read mailbox", SQLITE_MISMATCH);
        row[@(name)] = value;
      }
      [rows addObject:row];
    }
    if (rc != SQLITE_DONE) return failure(@"Query mailbox", rc);
    return success(@{@"rows": rows, @"changes": @(sqlite3_changes(_db))});
  } @finally {
    sqlite3_finalize(stmt);
  }
}

static NSDictionary *keychainQuery(NSString *key) {
  return @{(__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
           (__bridge id)kSecUseDataProtectionKeychain: @YES,
           (__bridge id)kSecAttrService: [NSBundle.mainBundle.bundleIdentifier stringByAppendingString:@".mac"],
           (__bridge id)kSecAttrAccount: key};
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(readSecret:(NSString *)key) {
  if (!key.length) return failure(@"Read keychain", errSecParam);
  NSMutableDictionary *query = keychainQuery(key).mutableCopy;
  query[(__bridge id)kSecReturnData] = @YES;
  CFTypeRef result = NULL;
  OSStatus rc = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
  if (rc == errSecItemNotFound) return success(nil);
  if (rc != errSecSuccess) return failure(@"Read keychain", rc);
  NSString *value = [[NSString alloc] initWithData:CFBridgingRelease(result) encoding:NSUTF8StringEncoding];
  return value ? success(value) : failure(@"Decode keychain item", errSecDecode);
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(writeSecret:(NSString *)key value:(NSString *)value) {
  NSData *data = [value dataUsingEncoding:NSUTF8StringEncoding];
  if (!key.length || !data) return failure(@"Save keychain item", errSecParam);
  NSMutableDictionary *query = keychainQuery(key).mutableCopy;
  NSDictionary *attributes = @{(__bridge id)kSecValueData: data,
                               (__bridge id)kSecAttrAccessible: (__bridge id)kSecAttrAccessibleWhenUnlockedThisDeviceOnly};
  OSStatus rc = SecItemUpdate((__bridge CFDictionaryRef)query, (__bridge CFDictionaryRef)attributes);
  if (rc == errSecItemNotFound) {
    [query addEntriesFromDictionary:attributes];
    rc = SecItemAdd((__bridge CFDictionaryRef)query, NULL);
  }
  return rc == errSecSuccess ? success(nil) : failure(@"Save keychain item", rc);
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(deleteSecret:(NSString *)key) {
  if (!key.length) return failure(@"Delete keychain item", errSecParam);
  OSStatus rc = SecItemDelete((__bridge CFDictionaryRef)keychainQuery(key));
  return (rc == errSecSuccess || rc == errSecItemNotFound) ? success(nil) : failure(@"Delete keychain item", rc);
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(sha256:(NSString *)text) {
  NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
  if (!data || data.length > UINT32_MAX) return failure(@"Digest", errSecParam);
  unsigned char bytes[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(data.bytes, (CC_LONG)data.length, bytes);
  NSMutableString *hex = [NSMutableString stringWithCapacity:2 * sizeof(bytes)];
  for (NSUInteger i = 0; i < sizeof(bytes); ++i) [hex appendFormat:@"%02x", bytes[i]];
  return success(hex);
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(randomBytes:(NSNumber *)count) {
  if (count.integerValue < 1 || count.integerValue > 1024) return failure(@"Random bytes", errSecParam);
  unsigned char bytes[1024];
  OSStatus rc = SecRandomCopyBytes(kSecRandomDefault, count.unsignedIntegerValue, bytes);
  if (rc != errSecSuccess) return failure(@"Random bytes", rc);
  NSMutableArray *result = [NSMutableArray arrayWithCapacity:count.unsignedIntegerValue];
  for (NSUInteger i = 0; i < count.unsignedIntegerValue; ++i) [result addObject:@(bytes[i])];
  return success(result);
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(uuid) {
  return success(NSUUID.UUID.UUIDString.lowercaseString);
}

@end
