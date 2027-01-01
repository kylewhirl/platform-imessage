#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#import <unistd.h>
// Supervised Tahoe pilot. The sole input is a private stdin object from interaction.mjs.
// Every step rechecks the isolated Messages process, title, and supervisor attestation.
// A write is never retried by this executable.
typedef AXUIElementRef AX;
static NSDictionary *p;
static NSString *guid, *title, *action;
static NSRunningApplication *app;
static AX root;
static BOOL owned;
static void tick(double d) {
  [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:d]];
}
static void closeOwned(void) {
  if (owned && app &&
      (!app.active ||
       ([action isEqual:@"close"] && app.processIdentifier == [p[@"ownedPID"] intValue])) &&
      !app.terminated)
    [app terminate];
}
static void stop(const char *why) {
  printf("STOP %s\n", why);
  fflush(stdout);
  closeOwned();
  exit(1);
}
static void requireOK(BOOL ok, const char *why) {
  if (!ok)
    stop(why);
}
static AX ax(id a) { return (__bridge AX)a; }
static id get(AX el, NSString *name) {
  if (!el)
    return nil;
  CFTypeRef v = NULL;
  if (AXUIElementCopyAttributeValue(el, (__bridge CFStringRef)name, &v) != 0)
    return nil;
  return CFBridgingRelease(v);
}
static NSString *role(AX x) { return get(x, @"AXRole"); }
static NSString *identifier(AX x) { return get(x, @"AXIdentifier"); }
static NSArray *windows(void) { return get(root, @"AXWindows"); }
// A short-lived nonce couples the shell’s exact chat ID check to this UI step.
static BOOL recorded(void) {
  NSData *blob =
      [NSData dataWithContentsOfFile:[p[@"automatic"] boolValue] ? @"auto/lease" : @"watch.private"];
  if (!blob)
    return NO;
  NSDictionary *d = [NSJSONSerialization JSONObjectWithData:blob options:0 error:NULL];
  return [d[@"nonce"] isEqual:p[@"nonce"]] &&
         [d[@"until"] doubleValue] > NSDate.date.timeIntervalSince1970 * 1000;
}
static NSArray *walk(NSArray *roots) {
  NSMutableArray *q = [NSMutableArray arrayWithArray:roots ?: @[]];
  for (NSUInteger i = 0; i < q.count; i++) {
    if (q.count > 1200)
      stop("unexpected UI size");
    AX x = ax(q[i]);
    NSString *r = role(x);
    if (!r)
      continue;
    if ([@[
          @"AXOutline", @"AXWebArea", @"AXBrowser", @"AXTable", @"AXList", @"AXStaticText",
          @"AXTextArea", @"AXTextField"
        ] containsObject:r])
      continue;
    if ([@[ @"TranscriptCollectionView", @"CKConversationListCollectionView", @"messageBodyField" ]
            containsObject:identifier(x)])
      continue;
    if ([@[ @"AXCollection", @"AXTable", @"AXList" ] containsObject:r] &&
        [get(x, @"AXChildren") count] > 18)
      continue;
    NSArray *children = get(x, @"AXChildren");
    if (children)
      [q addObjectsFromArray:children];
  }
  return q;
}
static BOOL matches(AX x, NSString *label) {
  for (NSString *k in @[ @"AXTitle", @"AXDescription", @"AXPlaceholderValue", @"AXHelp" ]) {
    NSString *v = get(x, k);
    if ([v isKindOfClass:NSString.class] && [v caseInsensitiveCompare:label] == NSOrderedSame)
      return YES;
  }
  return NO;
}
static NSArray *find(NSArray *q, NSArray *roles, NSArray *labels) {
  NSMutableArray *a = [NSMutableArray array];
  for (id e in q) {
    AX x = ax(e);
    if (!role(x) || ![roles containsObject:role(x)])
      continue;
    if (!labels.count) {
      [a addObject:e];
      continue;
    }
    for (NSString *l in labels)
      if (matches(x, l)) {
        [a addObject:e];
        break;
      }
  }
  return a;
}
static AX one(NSArray *a, const char *why) {
  requireOK(a.count == 1, why);
  return ax(a.firstObject);
}
static NSArray *all(void) { return walk(windows()); }
static AX mainWin(void) {
  NSMutableArray *wins = [NSMutableArray array];
  for (id w in windows())
    if ([get(ax(w), @"AXTitle") isEqual:title] ||
        ([p[@"automatic"] boolValue] && !title.length && windows().count == 1))
      [wins addObject:w];
  return wins.count == 1 ? ax(wins.firstObject) : NULL;
}
// Only compare the enrolled incoming text within the selected transcript. Return no UI content.
static BOOL containsAnchor(void) {
  NSString *anchor = p[@"anchor"];
  if (!anchor.length || !mainWin())
    return NO;
  NSMutableArray *items = [NSMutableArray array];
  for (id e in all())
    if ([identifier(ax(e)) isEqual:@"TranscriptCollectionView"])
      [items addObject:e];
  if (items.count != 1)
    return NO;
  for (int i = 0; i < items.count && i < 450; i++) {
    AX el = ax(items[i]);
    if ([role(el) isEqual:@"AXTextArea"] && [get(el, @"AXValue") isEqual:anchor])
      return YES;
    NSArray *children = get(el, @"AXChildren");
    if (children && children.count < 250)
      [items addObjectsFromArray:children];
  }
  return NO;
}
static BOOL selected(void) { return !app.terminated && mainWin() && recorded(); }
static void guardSelection(void) {
  requireOK(selected(), "selection changed");
  requireOK(!app.active || (!owned && app.processIdentifier == [p[@"ownedPID"] intValue]),
            "manual intervention");
  requireOK([p[@"expires"] doubleValue] > NSDate.date.timeIntervalSince1970 * 1000, "expired");
}
static void press(AX x) {
  guardSelection();
  requireOK([get(x, @"AXEnabled") boolValue], "control disabled");
  requireOK(AXUIElementPerformAction(x, kAXPressAction) == 0, "press rejected");
  tick(.6);
}
static void keyEvent(CGKeyCode key, NSString *value, CGEventFlags flags) {
  guardSelection();
  for (int i = 0; i < 2; i++) {
    CGEventRef k = CGEventCreateKeyboardEvent(NULL, key, i == 0);
    CGEventSetFlags(k, flags);
    if (value.length) {
      unichar buf[128];
      requireOK(value.length <= 128, "value length");
      [value getCharacters:buf];
      CGEventKeyboardSetUnicodeString(k, value.length, buf);
    }
    CGEventPostToPid(app.processIdentifier, k);
    CFRelease(k);
  }
  tick(.25);
}
static void launch(void) {
  NSWorkspaceOpenConfiguration *c = [NSWorkspaceOpenConfiguration configuration];
  c.activates = NO;
  c.hides = NO;
  c.createsNewApplicationInstance = YES;
  c.allowsRunningApplicationSubstitution = NO;
  c.addsToRecentItems = NO;
  SEL options = NSSelectorFromString(@"_setAdditionalLSOpenOptions:");
  if ([c respondsToSelector:options]) {
    IMP impl = [c methodForSelector:options];
    ((void (*)(id, SEL, id))impl)(
        c, options, @{
          @"_kLSOpenOptionLaunchWithoutRestoringStateKey" : @YES,
          @"_kLSOpenOptionPreferRunningInstanceKey" : @NO,
          @"_kLSOpenOptionWaitForApplicationToCheckInKey" : @YES,
          @"_kLSOpenOptionLaunchIsUserActionKey" : @NO
        });
  }
  NSArray *prior = [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.apple.MobileSMS"];
  __block BOOL done = NO;
  [NSWorkspace.sharedWorkspace
      openApplicationAtURL:[NSURL fileURLWithPath:@"/System/Applications/Messages.app"]
             configuration:c
         completionHandler:^(NSRunningApplication *a, NSError *err) {
           app = a;
           done = YES;
         }];
  for (int i = 0; i < 100 && !done; i++)
    tick(.1);
  requireOK(app && ![prior containsObject:app] && [app.bundleIdentifier isEqual:@"com.apple.MobileSMS"],
            "could not isolate Messages");
  owned = YES;
  for (int i = 0; i < 60 && !app.finishedLaunching; i++)
    tick(.1);
  requireOK(app.finishedLaunching, "launch timeout");
  tick(2.0);
  for (int step = 0; step < 3; step++) {
    NSAppleEventDescriptor *ev = [NSAppleEventDescriptor
        appleEventWithEventClass:kInternetEventClass
                         eventID:kAEGetURL
                targetDescriptor:[NSAppleEventDescriptor
                                     descriptorWithProcessIdentifier:app.processIdentifier]
                        returnID:kAutoGenerateReturnID
                   transactionID:kAnyTransactionID];
    NSString *url = [@"imessage:open?groupid="
        stringByAppendingString:[guid componentsSeparatedByString:@";"].lastObject];
    url = step ? [url stringByAppendingString:@"&body"] : @"imessage:open?address=&body";
    [ev setParamDescriptor:[NSAppleEventDescriptor descriptorWithString:url] forKeyword:keyDirectObject];
    NSError *err = nil;
    [ev sendEventWithOptions:NSAppleEventSendNeverInteract | NSAppleEventSendNoReply
                     timeout:5
                       error:&err];
    if (err) {
      printf("Apple event status %ld\n", (long)err.code);
      stop("open failed");
    }
    tick(1.2);
    if (step == 1 && recorded() && ![p[@"automatic"] boolValue])
      break;
  }
}
static AX composer(void) {
  NSMutableArray *a = [NSMutableArray array];
  for (id x in all())
    if ([identifier(ax(x)) isEqual:@"messageBodyField"])
      [a addObject:x];
  return one(a, "no unique composer");
}
static AX header(void) {
  if (!title.length && [p[@"automatic"] boolValue]) {
    NSMutableArray *a = [NSMutableArray array];
    for (id e in all())
      if ([identifier(ax(e)) isEqual:@"ConversationTitle"])
        [a addObject:e];
    return one(a, "ambiguous header");
  }
  return one(find(walk(@[ (__bridge id)mainWin() ]), @[ @"AXButton" ], @[ title ]),
             "no unique title button");
}
static BOOL memberMatch(AX x) {
  for (NSString *k in @[ @"AXTitle", @"AXDescription", @"AXHelp", @"AXValue", @"AXIdentifier" ]) {
    NSString *v = get(x, k);
    if (![v isKindOfClass:NSString.class])
      continue;
    NSString *digits =
        [[v componentsSeparatedByCharactersInSet:NSCharacterSet.decimalDigitCharacterSet.invertedSet]
            componentsJoinedByString:@""];
    NSString *member = p[@"member"];
    if ([digits isEqual:[member substringFromIndex:1]] || [digits isEqual:[member substringFromIndex:2]])
      return YES;
  }
  return NO;
}
int main() {
  @autoreleasepool {
    setbuf(stdout, NULL);
    p = [NSJSONSerialization
        JSONObjectWithData:NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
                   options:0
                     error:NULL];
    guid = p[@"guid"];
    title = p[@"title"];
    action = p[@"action"];
    requireOK(AXIsProcessTrusted() && (title.length || [p[@"automatic"] boolValue]) &&
                  [guid rangeOfString:@"^(any|iMessage);[+];chat[0-9]+$"
                              options:NSRegularExpressionSearch]
                          .location == 0,
              "preflight");
    if ([p[@"automatic"] boolValue]) {
      NSArray *allowed = @[
        @"open", @"close", @"contact", @"details", @"edit", @"editor", @"rename", @"emojiPanel",
        @"searchEmoji", @"chooseEmoji", @"color", @"photo", @"cancelEditor", @"compose", @"clearPreview",
        @"messages"
      ];
      requireOK([allowed containsObject:action], "action unavailable");
    }
    int pid = [p[@"pid"] intValue];
    if (!pid) {
      requireOK([action isEqual:@"open"], "must open first");
      launch();
    } else
      app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    requireOK([app.bundleIdentifier isEqual:@"com.apple.MobileSMS"], "bad instance");
    root = AXUIElementCreateApplication(app.processIdentifier);
    AXUIElementSetMessagingTimeout(root, 1);
    printf("PID %d\n", app.processIdentifier);
    if ([action isEqual:@"close"]) {
      requireOK(pid == [p[@"ownedPID"] intValue] && pid > 1 &&
                    fabs([app.launchDate timeIntervalSince1970] - [p[@"launched"] doubleValue]) < .01,
                "instance changed");
      if (selected() && find(all(), @[ @"AXPopover" ], nil).count == 1) {
        keyEvent(53, nil, 0);
        tick(.4);
      }
      if (selected() && find(all(), @[ @"AXSheet" ], nil).count == 1) {
        NSArray *dismiss = find(all(), @[ @"AXButton" ], @[ @"Cancel" ]);
        if (dismiss.count == 1)
          press(ax(dismiss[0]));
      }
      if (selected() && find(all(), @[ @"AXSheet" ], nil).count == 2) {
        NSArray *discard = find(all(), @[ @"AXButton" ], @[ @"Discard Changes", @"Discard Changes…" ]);
        if (discard.count == 1)
          press(ax(discard[0]));
      }
      [app terminate];
      tick(.55);
      return 0;
    }
    printf("LAUNCHED %.6f\n", [app.launchDate timeIntervalSince1970]);
    requireOK(owned || fabs([app.launchDate timeIntervalSince1970] - [p[@"launched"] doubleValue]) < .01,
              "instance changed");
    for (int i = 0; i < 15 && !selected(); i++)
      tick(.25);
    printf("title %d guid %d active %d windows %lu hidden %d\n", mainWin() != NULL, recorded(),
           app.active, (unsigned long)windows().count, app.hidden);
    requireOK(owned || pid == [p[@"ownedPID"] intValue], "unowned instance");
    guardSelection();
    tick(.3);
    guardSelection();

    if ([p[@"automatic"] boolValue] &&
        ([@[ @"open", @"details", @"contact", @"compose", @"messages" ] containsObject:action]))
      requireOK(containsAnchor(), "incoming message not visible");
    if ([action isEqual:@"compose"]) {
      AX field = composer();
      AX entry = ax(get(field, @"AXParent"));
      NSString *draft = p[@"draft"];
      requireOK(draft.length && draft.length < 600 && ![draft containsString:@"\uFFFC"], "bad draft");
      requireOK([identifier(entry) isEqual:@"MessageEntryView"] &&
                    [get(entry, @"AXChildren") count] == 4 && ![get(field, @"AXValue") length] &&
                    [get(field, @"AXNumberOfCharacters") integerValue] == 0,
                "occupied composer");
      NSAppleEventDescriptor *ev = [NSAppleEventDescriptor
          appleEventWithEventClass:kInternetEventClass
                           eventID:kAEGetURL
                  targetDescriptor:[NSAppleEventDescriptor descriptorWithProcessIdentifier:pid]
                          returnID:kAutoGenerateReturnID
                     transactionID:kAnyTransactionID];
      NSString *encoded = [draft
          stringByAddingPercentEncodingWithAllowedCharacters:NSCharacterSet.alphanumericCharacterSet];
      NSString *url =
          [NSString stringWithFormat:@"imessage:open?groupid=%@&body=%@",
                                     [guid componentsSeparatedByString:@";"].lastObject, encoded];
      [ev setParamDescriptor:[NSAppleEventDescriptor descriptorWithString:url]
                  forKeyword:keyDirectObject];
      guardSelection();
      NSError *err = nil;
      [ev sendEventWithOptions:NSAppleEventSendNeverInteract | NSAppleEventSendNoReply
                       timeout:5
                         error:&err];
      requireOK(err == nil, "could not prepare draft");
      tick(1.3);
      requireOK([get(composer(), @"AXValue") isEqual:draft], "draft did not match");
    }
    if ([action isEqual:@"clearPreview"]) {
      AX field = composer();
      requireOK([get(field, @"AXValue") isEqual:p[@"draft"]] && containsAnchor(), "draft changed");
      AXUIElementSetAttributeValue(field, kAXFocusedAttribute, kCFBooleanTrue);
      tick(.2);
      requireOK([get(root, @"AXFocusedUIElement") isEqual:(__bridge id)field], "draft focus");
      keyEvent(0, nil, kCGEventFlagMaskCommand);
      requireOK([get(field, @"AXSelectedText") isEqual:p[@"draft"]], "draft selection");
      keyEvent(51, nil, 0);
      tick(.3);
      requireOK(![get(field, @"AXValue") length], "draft remains");
    }
    if ([action isEqual:@"contact"]) {
      // One private, generated vCard. Never let a message choose a file or a destination.
      AX field = composer();
      AX entry = ax(get(field, @"AXParent"));
      requireOK([identifier(entry) isEqual:@"MessageEntryView"] &&
                    [get(entry, @"AXChildren") count] == 4 && ![get(field, @"AXValue") length] &&
                    [get(field, @"AXNumberOfCharacters") integerValue] == 0,
                "occupied composer");
      NSURL *file = [NSURL fileURLWithPath:@"auto/Trellis.vcf"];
      NSData *card = [NSData dataWithContentsOfURL:file];
      requireOK(card.length && card.length < 512 &&
                    [card isEqual:[p[@"vcard"] dataUsingEncoding:NSUTF8StringEncoding]],
                "unexpected card");
      requireOK(AXUIElementSetAttributeValue(field, kAXFocusedAttribute, kCFBooleanTrue) == 0,
                "no focus");
      tick(.3);
      requireOK([get(root, @"AXFocusedUIElement") isEqual:(__bridge id)field], "lost focus");
      NSPasteboard *board = NSPasteboard.generalPasteboard;
      NSInteger serial = board.changeCount;
      NSMutableArray *backup = [NSMutableArray array];
      NSUInteger total = 0;
      for (NSPasteboardItem *source in board.pasteboardItems) {
        NSPasteboardItem *copy = [[NSPasteboardItem alloc] init];
        for (NSString *type in source.types) {
          requireOK(![type containsString:@"ConcealedType"] && ![type containsString:@"TransientType"],
                    "sensitive pasteboard");
          NSData *data = [source dataForType:type];
          total += data.length;
          requireOK(data && total < 4194304 && [copy setData:data forType:type],
                    "cannot preserve clipboard");
        }
        [backup addObject:copy];
      }
      guardSelection();
      requireOK(board.changeCount == serial, "clipboard changed");
      [board prepareForNewContentsWithOptions:NSPasteboardContentsCurrentHostOnly];
      BOOL ready = [board writeObjects:@[ file ]];
      NSInteger posted = board.changeCount;
      if (ready && [get(root, @"AXFocusedUIElement") isEqual:(__bridge id)field]) {
        for (int i = 0; i < 2; i++) {
          CGEventRef k = CGEventCreateKeyboardEvent(NULL, 9, i == 0);
          CGEventSetFlags(k, kCGEventFlagMaskCommand);
          CGEventPostToPid(pid, k);
          CFRelease(k);
        }
        tick(1.3);
      }
      BOOL unchanged = board.changeCount == posted;
      if (unchanged) {
        [board prepareForNewContentsWithOptions:NSPasteboardContentsCurrentHostOnly];
        if (backup.count)
          [board writeObjects:backup];
      }
      field = composer();
      requireOK(ready && unchanged && [get(root, @"AXFocusedUIElement") isEqual:(__bridge id)field] &&
                    [get(field, @"AXNumberOfCharacters") integerValue] == 2 && containsAnchor(),
                "unverified card");
      keyEvent(36, nil, 0);
      return 0;
    }
    if ([action isEqual:@"open"]) {
      requireOK(header() != NULL, "missing header");
    }
    if ([action isEqual:@"details"]) {
      if (find(all(), @[ @"AXMenuButton" ], @[ @"edit" ]).count == 0)
        press(header());
      tick(1.1);
    }
    if ([@[ @"searchEmoji", @"results", @"chooseEmoji" ] containsObject:action]) {
      // Only the picker may accept more than one selection step. Never repeat Done.
      if ([action isEqual:@"chooseEmoji"])
        tick(.8);
      AX pop = one(find(all(), @[ @"AXPopover" ], nil), "no emoji popup");
      NSArray *q = walk(@[ (__bridge id)pop ]);
      AX search = one(find(q, @[ @"AXTextField" ], nil), "no search");
      if ([action isEqual:@"searchEmoji"]) {
        requireOK([get(root, @"AXFocusedUIElement") isEqual:(__bridge id)search], "search focus");
        NSString *query = p[@"query"];
        int codes[] = {0,  11, 8,  2,  14, 3,  5,  4, 34, 38, 40, 37, 46, 45,
                       31, 35, 12, 15, 1,  17, 32, 9, 13, 7,  16, 6,  49};
        for (int i = 0; i < query.length; i++) {
          NSUInteger code =
              [@"abcdefghijklmnopqrstuvwxyz " rangeOfString:[query substringWithRange:NSMakeRange(i, 1)]]
                  .location;
          requireOK(code < 27 && [get(root, @"AXFocusedUIElement") isEqual:(__bridge id)search],
                    "lost search focus");
          keyEvent(codes[code], nil, 0);
        }
        tick(.75);
      }
      requireOK([get(search, @"AXValue") isEqual:p[@"query"]], "query mismatch");
      AX table = one(find(q, @[ @"AXTable" ], nil), "no results table");
      NSArray *cells = walk(get(table, @"AXChildren"));
      AX list = one(find(cells, @[ @"AXList" ], nil), "no result list");
      cells = walk(get(list, @"AXChildren"));
      for (int i = 0; i < 4 && cells.count == 1 && [role(ax(cells[0])) isEqual:@"AXList"]; i++)
        cells = walk(get(ax(cells[0]), @"AXChildren"));
      printf("results count %lu\n", (unsigned long)cells.count);
      NSMutableOrderedSet *hits = [NSMutableOrderedSet orderedSet];
      for (id e in cells) {
        AX x = ax(e);
        if ([role(x) isEqual:@"AXUnknown"] && matches(x, p[@"emoji"]))
          [hits addObject:e];
      }
      if ([action isEqual:@"chooseEmoji"]) {
        AX hit = one(hits.array, "emoji not unique");
        guardSelection();
        CFArrayRef raw = NULL;
        AXUIElementCopyActionNames(hit, &raw);
        NSArray *actions = CFBridgingRelease(raw);
        requireOK([actions containsObject:@"AXPress"], "no action");
        if (!app.active && pid == [p[@"ownedPID"] intValue]) {
          guardSelection();
          requireOK(AXUIElementPerformAction(hit, kAXPressAction) == 0, "no selection");
          tick(.8);
          if (find(all(), @[ @"AXPopover" ], nil).count == 0)
            return 0;
          if ([get(root, @"AXFocusedUIElement") isEqual:(__bridge id)search])
            keyEvent(36, nil, 0);
          tick(.7);
          if (find(all(), @[ @"AXPopover" ], nil).count == 0)
            return 0;
          [app activateWithOptions:0];
          tick(1.1);
        }
        guardSelection();
        requireOK(matches(hit, p[@"emoji"]), "result changed");
        requireOK(AXUIElementPerformAction(hit, kAXPressAction) == 0, "emoji rejected");
        tick(1.1);
        if (find(all(), @[ @"AXPopover" ], nil).count == 1 && matches(hit, p[@"emoji"]) &&
            [get(search, @"AXValue") isEqual:p[@"query"]]) {
          guardSelection();
          requireOK(AXUIElementPerformAction(hit, kAXPressAction) == 0, "emoji not chosen");
          tick(1);
        }
        requireOK(find(all(), @[ @"AXPopover" ], nil).count == 0, "picker still open");
      }
    }
    if ([action isEqual:@"leavePrompt"]) {
      requireOK([p[@"handles"] count] >= 3 && find(all(), @[ @"AXSheet" ], nil).count == 0,
                "unexpected roster or prompt");
      press(one(find(all(), @[ @"AXButton" ], @[ @"Leave this conversation" ]),
                "no unique leave control"));
      tick(.6);
    }
    if ([action isEqual:@"leave"] || [action isEqual:@"leaveCancel"]) {
      AX prompt = one(find(all(), @[ @"AXSheet" ], nil), "missing modal");
      NSArray *q = walk(@[ (__bridge id)prompt ]);
      if ([action isEqual:@"leaveCancel"]) {
        // Tahoe can include multiple departure variants. Only Cancel is actionable in this preview.
        BOOL offersLeave = NO;
        for (id e in find(q, @[ @"AXButton", @"AXStaticText" ], nil)) {
          for (NSString *key in @[ @"AXTitle", @"AXDescription", @"AXValue" ]) {
            id value = get(ax(e), key);
            if ([value isKindOfClass:NSString.class] &&
                [[value lowercaseString] containsString:@"leave"])
              offersLeave = YES;
          }
        }
        AX cancel = one(find(q, @[ @"AXButton" ], @[ @"Cancel" ]), "no cancel");
        press(cancel);
        tick(.45);
        requireOK(find(all(), @[ @"AXSheet" ], nil).count == 0, "dismissal not verified");
        requireOK(offersLeave, "unrecognized departure prompt");
        return 0;
      }
      requireOK(find(q, @[ @"AXButton" ], @[ @"Cancel" ]).count == 1 &&
                    find(q, @[ @"AXButton" ], @[ @"Leave", @"Leave this conversation" ]).count == 1 &&
                    find(q, @[ @"AXButton" ], nil).count == 2,
                "unknown modal");
      {
        requireOK([p[@"authorizeDeparture"] boolValue], "departure not selected");
        press(one(find(q, @[ @"AXButton" ], @[ @"Leave", @"Leave this conversation" ]), "no leave"));
        return 0;
      }
    }
    if ([action isEqual:@"scroll"]) {
      NSMutableArray *btns = [NSMutableArray array];
      for (id e in find(all(), @[ @"AXButton" ], @[ @"add" ]))
        if (![identifier(ax(get(ax(e), @"AXParent"))) isEqual:@"MessageEntryView"])
          [btns addObject:e];
      AX el = one(btns, "member add not visible");
      for (int j = 0; j < 8 && el; j++) {
        CFArrayRef raw = NULL;
        AXUIElementCopyActionNames(el, &raw);
        NSArray *actions = CFBridgingRelease(raw);
        printf("parent %s", role(el).UTF8String);
        for (NSString *k in actions)
          if ([k containsString:@"Scroll"])
            printf(" %s", k.UTF8String);
        printf("\n");
        if ([actions containsObject:@"AXScrollDownByPage"]) {
          guardSelection();
          AXUIElementPerformAction(el, CFSTR("AXScrollDownByPage"));
          tick(.8);
          break;
        }
        el = ax(get(el, @"AXParent"));
      }
    }
    if ([action isEqual:@"addPanel"]) {
      NSMutableArray *btns = [NSMutableArray array];
      for (id e in find(all(), @[ @"AXButton" ], @[ @"add" ]))
        if (![identifier(ax(get(ax(e), @"AXParent"))) isEqual:@"MessageEntryView"])
          [btns addObject:e];
      press(one(btns, "no unique member add"));
      tick(.4);
    }
    if ([action isEqual:@"chooseRecipient"]) {
      AX panel = one(find(all(), @[ @"AXSheet" ], nil), "no sheet");
      NSMutableArray *matches = [NSMutableArray array];
      for (id e in find(walk(@[ (__bridge id)panel ]), @[ @"AXButton" ], nil))
        if (memberMatch(ax(e)))
          [matches addObject:e];
      press(one(matches, "recipient not unique"));
      tick(.7);
    }
    if ([action isEqual:@"add"] && [p[@"tokenReady"] boolValue]) {
      AX panel = one(find(all(), @[ @"AXSheet" ], nil), "no sheet");
      NSArray *q = walk(@[ (__bridge id)panel ]);
      requireOK(memberMatch(one(find(q, @[ @"AXPopUpButton" ], nil), "recipient count")) &&
                    find(q, @[ @"AXTextField" ], @[ @"to:" ]).count == 1,
                "recipient mismatch");
      requireOK(app.processIdentifier == [p[@"ownedPID"] intValue], "secondary only");
      if (!app.active) {
        [app activateWithOptions:0];
        tick(.9);
      }
      requireOK(memberMatch(one(find(walk(@[ (__bridge id)panel ]), @[ @"AXPopUpButton" ], nil),
                                "recipient count")) &&
                    [get(root, @"AXFocusedWindow") isEqual:(__bridge id)panel],
                "sheet changed");
      printf("active before confirm %d\n", app.active);
      press(one(find(q, @[ @"AXButton" ], @[ @"add" ]), "add unavailable"));
      printf("submitted add\n");
      tick(.5);
    }
    if ([action isEqual:@"stageAdd"]) {
      AX panel = one(find(all(), @[ @"AXSheet" ], nil), "no sheet");
      AX field = one(find(walk(@[ (__bridge id)panel ]), @[ @"AXTextField" ], @[ @"to:" ]),
                     "no recipient field");
      NSString *v = get(field, @"AXValue");
      requireOK(![v length], "occupied");
      guardSelection();
      AXUIElementSetAttributeValue(field, kAXFocusedAttribute, kCFBooleanTrue);
      tick(.25);
      requireOK([get(root, @"AXFocusedUIElement") isEqual:(__bridge id)field], "recipient focus");
      keyEvent(24, nil, kCGEventFlagMaskShift);
      for (int j = 1; j < 12; j++) {
        int codes[] = {29, 18, 19, 20, 21, 23, 22, 26, 28, 25};
        NSString *member = p[@"member"];
        requireOK([get(root, @"AXFocusedUIElement") isEqual:(__bridge id)field], "focus lost");
        keyEvent(codes[[[member substringWithRange:NSMakeRange(j, 1)] intValue]], nil, 0);
      }
      tick(.6);
      printf("recipient exact %d\n", memberMatch(field));
    }
    if ([action hasPrefix:@"menu"]) {
      NSMutableArray *buttons = [NSMutableArray array];
      for (id e in find(all(), @[ @"AXButton" ], nil)) {
        NSString *desc = [[NSString stringWithFormat:@"%@ %@ %@ %@", get(ax(e), @"AXTitle"),
                                                     get(ax(e), @"AXDescription"), get(ax(e), @"AXHelp"),
                                                     identifier(ax(e))] lowercaseString];
        if ([desc containsString:@"view"] && [desc containsString:@"group"])
          [buttons addObject:e];
      }
      int index = [[action substringFromIndex:4] intValue];
      requireOK(index >= 0 && index < buttons.count && buttons.count == [p[@"handles"] count],
                "no member buttons");
      {
        guardSelection();
        requireOK(AXUIElementPerformAction(ax(buttons[index]), kAXShowMenuAction) == 0, "menu rejected");
        tick(.8);
      }
    }
    if ([action isEqual:@"remove"] && ![p[@"confirmRemoval"] boolValue]) {
      AX menu = one(find(all(), @[ @"AXMenu" ], nil), "no unique menu");
      NSArray *items = find(walk(@[ (__bridge id)menu ]), @[ @"AXMenuItem" ], nil);
      int count = 0;
      NSMutableArray *rem = [NSMutableArray array];
      for (id e in items) {
        if (memberMatch(ax(e)))
          count++;
        NSString *v = [get(ax(e), @"AXTitle") lowercaseString];
        if ([v hasPrefix:@"remove"] && [v containsString:@"from"] && [v containsString:@"group"] &&
            ![v containsString:@"delete"])
          [rem addObject:e];
      }
      requireOK(count == 1, "no exact member");
      press(one(rem, "no unique Remove from Group"));
      tick(.6);
    }
    if ([action isEqual:@"remove"] && [p[@"confirmRemoval"] boolValue]) {
      AX panel = one(find(all(), @[ @"AXSheet" ], nil), "no sheet");
      NSArray *q = walk(@[ (__bridge id)panel ]);
      BOOL found = NO;
      for (id e in find(q, @[ @"AXStaticText" ], nil)) {
        NSString *s = [get(ax(e), @"AXValue") lowercaseString];
        if ([s hasPrefix:@"remove "] && [s containsString:@"conversation"] &&
            ![s containsString:@"delete"])
          found = YES;
      }
      requireOK(found && find(q, @[ @"AXButton" ], nil).count == 2 &&
                    find(q, @[ @"AXButton" ], @[ @"Cancel" ]).count == 1,
                "confirmation mismatch");
      press(one(find(q, @[ @"AXButton" ], @[ @"Remove" ]), "no remove"));
      printf("removal confirmed\n");
      return 0;
    }
    if ([action isEqual:@"edit"]) {
      NSMutableArray *buttons = [NSMutableArray array];
      for (id e in find(all(), @[ @"AXMenuButton" ], @[ @"edit" ]))
        if ([role(ax(get(ax(e), @"AXParent"))) isEqual:@"AXMenuButton"])
          [buttons addObject:e];
      press(one(buttons, "no edit menu"));
    }
    if ([action isEqual:@"editor"]) {
      NSMutableOrderedSet *items = [NSMutableOrderedSet orderedSet];
      for (id e in find(all(), @[ @"AXMenuItem" ], nil)) {
        NSString *v = [get(ax(e), @"AXTitle") lowercaseString];
        if ([v containsString:@"edit"] && [v containsString:@"name"] && [v containsString:@"photo"] &&
            [identifier(ax(e)).lowercaseString containsString:@"name"])
          [items addObject:e];
      }
      press(one(items.array, "no unique name/photo item"));
      tick(.65);
    }

    if ([@[ @"rename", @"sheet", @"cancelEditor", @"emojiPanel", @"color", @"photo" ]
            containsObject:action]) {
      AX sheet = one(find(all(), @[ @"AXSheet" ], nil), "missing editor");
      NSArray *q = walk(@[ (__bridge id)sheet ]);
      BOOL picker = NO;
      for (id e in q)
        if ([identifier(ax(e)) isEqual:@"CNVisualIdentityPickerView"])
          picker = YES;
      requireOK(picker, "unexpected editor");
      AX field = one(find(q, @[ @"AXTextField" ], nil), "ambiguous name");
      requireOK([get(field, @"AXValue") isEqual:title] ||
                    (!title.length && ![get(field, @"AXValue") length]),
                "wrong editor title");
      printf("editor target matched\n");
      if ([action isEqual:@"cancelEditor"]) {
        press(one(find(q, @[ @"AXButton" ], @[ @"Cancel" ]), "missing cancel"));
        return 0;
      }
      if ([action isEqual:@"color"] || [action isEqual:@"photo"]) {
        requireOK(
            [get(one(find(q, @[ @"AXTextArea" ], nil), "no symbol"), @"AXValue") isEqual:p[@"emoji"]],
            "emoji mismatch");
        NSMutableArray *swatches = [NSMutableArray array];
        for (id e in find(q, @[ @"AXButton" ], nil)) {
          NSString *v = [get(ax(e), @"AXDescription") lowercaseString];
          if ([v hasPrefix:p[@"emoji"]] &&
              [v hasSuffix:[p[@"color"] stringByAppendingString:@" background"]] &&
              ![v containsString:@"gray"])
            [swatches addObject:e];
        }
        requireOK(swatches.count >= 1, "unexpected color choices");
        AX choice = ax(swatches.firstObject);
        if ([action isEqual:@"color"]) {
          if (![get(choice, @"AXSelected") boolValue])
            press(choice);
          tick(.5);
          requireOK([get(choice, @"AXSelected") boolValue], "color not selected");
        }
        if ([action isEqual:@"photo"]) {
          requireOK([get(choice, @"AXSelected") boolValue] && [get(field, @"AXValue") isEqual:title],
                    "swatch or title changed");
          press(one(find(q, @[ @"AXButton" ], @[ @"Done" ]), "Done not unique"));
          printf("image submitted\n");
          return 0;
        }
        printf("selected %d described %d val %d\n", [get(choice, @"AXSelected") boolValue],
               [[get(choice, @"AXDescription") lowercaseString] containsString:@"selected"],
               [get(choice, @"AXValue") boolValue]);
      }
      if ([action isEqual:@"emojiPanel"]) {
        NSMutableArray *choices = [NSMutableArray array];
        for (id e in find(q, @[ @"AXButton" ], nil)) {
          NSString *label = [get(ax(e), @"AXDescription") lowercaseString];
          if ([label containsString:@"add"] && [label containsString:@"emoji"])
            [choices addObject:e];
        }
        requireOK(choices.count > 0, "no emoji action");
        press(ax(choices.firstObject));
        tick(.65);
      }
      if ([action isEqual:@"rename"]) {
        NSString *value = p[@"newName"];
        requireOK(value.length && ![value isEqual:title], "invalid title");
        guardSelection();
        requireOK(AXUIElementSetAttributeValue(field, kAXFocusedAttribute, kCFBooleanTrue) == 0,
                  "failed focus");
        tick(.3);
        if (![get(root, @"AXFocusedUIElement") isEqual:(__bridge id)field]) {
          AXUIElementPerformAction(field, kAXPressAction);
          tick(.3);
          AXUIElementSetAttributeValue(field, kAXFocusedAttribute, kCFBooleanTrue);
        }
        for (int i = 0; i < 8 && ![get(root, @"AXFocusedUIElement") isEqual:(__bridge id)field]; i++)
          tick(.2);
        requireOK([get(root, @"AXFocusedUIElement") isEqual:(__bridge id)field], "focus mismatch");
        NSUInteger start = 0;
        {
          keyEvent(0, nil, kCGEventFlagMaskCommand);
          requireOK([get(field, @"AXSelectedText") isEqual:get(field, @"AXValue")], "select mismatch");
        }
        int codes[] = {0,  11, 8,  2,  14, 3,  5,  4, 34, 38, 40, 37, 46, 45,
                       31, 35, 12, 15, 1,  17, 32, 9, 13, 7,  16, 6,  49, 26};
        for (int j = (int)start; j < value.length; j++) {
          NSString *part = [value substringWithRange:NSMakeRange(j, 1)];
          BOOL shifted = ![part.lowercaseString isEqual:part] || [part isEqual:@"&"];
          NSUInteger code =
              [@"abcdefghijklmnopqrstuvwxyz &" rangeOfString:part.lowercaseString].location;
          requireOK(code < 28 && [get(root, @"AXFocusedUIElement") isEqual:(__bridge id)field],
                    "unsupported key or focus changed");
          keyEvent((CGKeyCode)codes[code], nil, shifted ? kCGEventFlagMaskShift : 0);
          for (int z = 0; z < 8 && ![get(field, @"AXValue") isEqual:[value substringToIndex:j + 1]]; z++)
            tick(.12);
          printf("step %d\n", j + 1);
          requireOK([get(field, @"AXValue") isEqual:[value substringToIndex:j + 1]],
                    "keystroke rejected");
        }
        tick(.4);
        requireOK([get(field, @"AXValue") isEqual:value], "new name rejected");
        printf("name set\n");
        keyEvent(48, nil, 0);
        tick(.5);
        requireOK([get(field, @"AXValue") isEqual:value], "editor changed");
        press(one(find(all(), @[ @"AXButton" ], @[ @"done" ]), "no unique Done"));
        printf("submitted\n");
        return 0;
      }
    }
    if ([action isEqual:@"messages"]) {
      AX field = composer();
      AX entry = ax(get(field, @"AXParent"));
      requireOK([identifier(entry) isEqual:@"MessageEntryView"] &&
                    [get(entry, @"AXChildren") count] == 3 &&
                    [get(field, @"AXValue") isEqual:p[@"draft"]],
                "draft not exact or extra content");
      guardSelection();
      AXError err = AXUIElementSetAttributeValue(field, kAXFocusedAttribute, kCFBooleanTrue);
      tick(.25);
      printf("focused status %d field %d root %d\n", err, [get(field, @"AXFocused") boolValue],
             [get(root, @"AXFocusedUIElement") isEqual:(__bridge id)field]);
      if ([action isEqual:@"messages"]) {
        requireOK([get(field, @"AXFocused") boolValue] &&
                      [get(root, @"AXFocusedUIElement") isEqual:(__bridge id)field] &&
                      [get(field, @"AXValue") isEqual:p[@"draft"]] &&
                      [get(entry, @"AXChildren") count] == 3,
                  "draft focus failed");
        guardSelection();
        for (int i = 0; i < 2; i++) {
          CGEventRef key = CGEventCreateKeyboardEvent(NULL, 36, i == 0);
          CGEventSetFlags(key, 0);
          CGEventPostToPid(pid, key);
          CFRelease(key);
        }
        printf("posted\n");
        tick(.8);
        printf("cleared %d\n", [get(field, @"AXValue") isEqual:@""]);
        return 0;
      }
    }
    CFRelease(root);
    return 0;
  }
}
