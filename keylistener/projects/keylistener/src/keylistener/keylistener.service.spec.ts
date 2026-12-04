import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { KeyListener } from './keylistener.service';

// ---------------------------------------------------------------------------
// KeyListener is a plain service with two constructor dependencies, so we
// construct it directly with fakes instead of going through TestBed:
//  - ComponentContributor only needs addComponentListener (to verify the
//    service registers itself).
//  - ServoyPublicService only needs sendServiceChanges (callbacks sync to the
//    server) and createJSEvent (wraps the DOM event for the callback).
//  - The component passed to componentCreated() is a fake exposing a native
//    element / child and a renderer whose listen() captures the keyup handler,
//    so tests can fire synthetic key events into it.
// ---------------------------------------------------------------------------

function createFakes() {
    const contributor = { addComponentListener: vi.fn() };
    const servoyService = {
        sendServiceChanges: vi.fn(),
        createJSEvent: vi.fn((event: unknown, type: string) => ({ type, event }))
    };
    return { contributor, servoyService };
}

// Builds a fake Servoy component whose element carries the keylistener attribute.
// Returns the captured keyup handler so a test can dispatch events into it.
function createComponent(attribute: string | null, child: HTMLElement = document.createElement('input')) {
    const element = document.createElement('div');
    if (attribute) element.setAttribute('keylistener', attribute);
    const handlers: Record<string, (event: any) => void> = {};
    const renderer = {
        listen: vi.fn((_target: unknown, eventName: string, handler: (event: any) => void) => {
            handlers[eventName] = handler;
            return () => undefined;
        })
    };
    const component: any = {
        getNativeChild: () => child,
        getNativeElement: () => element,
        getRenderer: () => renderer
    };
    return { component, renderer, handlers, child };
}

// A keyup event shaped like what the handler reads (key, keyCode, modifiers, target).
function keyEvent(target: HTMLInputElement, init: KeyboardEventInit & { keyCode?: number } = {}) {
    const event = new KeyboardEvent('keyup', init);
    Object.defineProperty(event, 'target', { value: target });
    if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode });
    return event;
}

describe('KeyListener', () => {
    let service: KeyListener;
    let fakes: ReturnType<typeof createFakes>;

    beforeEach(() => {
        fakes = createFakes();
        service = new KeyListener(fakes.contributor as any, fakes.servoyService as any);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('registers itself as component listener on construction', () => {
        expect(fakes.contributor.addComponentListener).toHaveBeenCalledWith(service);
    });

    describe('addKeyListener / removeKeyListener', () => {
        it('adds a callback and syncs the callbacks to the server', () => {
            const cb = vi.fn();
            service.addKeyListener('k1', cb, false, 100, '[0-9]', '');

            expect(service.callbacks).toEqual([{ callbackKey: 'k1', callback: cb, delay: 100, regexPattern: '[0-9]', regexReplacement: '' }]);
            expect(fakes.servoyService.sendServiceChanges).toHaveBeenCalledWith('keyListener', 'callbacks', service.callbacks);
        });

        it('keeps existing callbacks for the same key when clearCB is false', () => {
            service.addKeyListener('k1', vi.fn());
            service.addKeyListener('k1', vi.fn());
            expect(service.callbacks.length).toBe(2);
        });

        it('replaces existing callbacks for the same key when clearCB is true', () => {
            const second = vi.fn();
            service.addKeyListener('k1', vi.fn());
            service.addKeyListener('k2', vi.fn());
            service.addKeyListener('k1', second, true);

            expect(service.callbacks.map(c => c.callbackKey)).toEqual(['k2', 'k1']);
            expect(service.callbacks[1].callback).toBe(second);
        });

        it('removes a callback, syncs and returns true', () => {
            service.addKeyListener('k1', vi.fn());
            fakes.servoyService.sendServiceChanges.mockClear();

            expect(service.removeKeyListener('k1')).toBe(true);
            expect(service.callbacks).toEqual([]);
            expect(fakes.servoyService.sendServiceChanges).toHaveBeenCalledWith('keyListener', 'callbacks', []);
        });

        it('returns false and does not sync when the key is unknown', () => {
            service.addKeyListener('k1', vi.fn());
            fakes.servoyService.sendServiceChanges.mockClear();

            expect(service.removeKeyListener('nope')).toBe(false);
            expect(service.callbacks.length).toBe(1);
            expect(fakes.servoyService.sendServiceChanges).not.toHaveBeenCalled();
        });

        it('callbacks setter replaces the list (server -> client sync)', () => {
            const list = [{ callbackKey: 'x', callback: vi.fn() }];
            service.callbacks = list as any;
            expect(service.callbacks).toBe(list);
        });
    });

    describe('componentCreated', () => {
        it('does not listen when the element has no keylistener attribute', () => {
            const { component, renderer } = createComponent(null);
            service.componentCreated(component);
            expect(renderer.listen).not.toHaveBeenCalled();
        });

        it('listens for keyup on the native child when the attribute is set', () => {
            const { component, renderer, child } = createComponent('k1');
            service.componentCreated(component);
            expect(renderer.listen).toHaveBeenCalledWith(child, 'keyup', expect.any(Function));
        });

        it('falls back to the keylistener attribute of the native child', () => {
            const cb = vi.fn();
            service.addKeyListener('childKey', cb);
            const child = document.createElement('input');
            child.setAttribute('keylistener', 'childKey');
            const { component, renderer, handlers } = createComponent(null, child);
            service.componentCreated(component);

            expect(renderer.listen).toHaveBeenCalledWith(child, 'keyup', expect.any(Function));
            child.value = 'x';
            handlers['keyup'](keyEvent(child, { key: 'x' }));
            expect(cb).toHaveBeenCalledTimes(1);
        });

        it('calls the matching callback with value, JSEvent, keyCode and modifiers', () => {
            const cb = vi.fn();
            service.addKeyListener('k1', cb);
            const { component, handlers, child } = createComponent('k1');
            service.componentCreated(component);

            const input = child as HTMLInputElement;
            input.value = 'abc';
            const event = keyEvent(input, { key: 'c', keyCode: 67, altKey: true, ctrlKey: false, shiftKey: true });
            handlers['keyup'](event);

            expect(fakes.servoyService.createJSEvent).toHaveBeenCalledWith(event, 'keyup');
            expect(cb).toHaveBeenCalledWith('abc', { type: 'keyup', event }, 67, true, false, true, false);
        });

        it('does nothing when no callback is registered for the attribute', () => {
            service.addKeyListener('other', vi.fn());
            const { component, handlers, child } = createComponent('k1');
            service.componentCreated(component);

            handlers['keyup'](keyEvent(child as HTMLInputElement, { key: 'a' }));
            expect(fakes.servoyService.createJSEvent).not.toHaveBeenCalled();
        });

        it('uses event.detail as the key event when present (custom event wrapper)', () => {
            const cb = vi.fn();
            service.addKeyListener('k1', cb);
            const { component, handlers, child } = createComponent('k1');
            service.componentCreated(component);

            const input = child as HTMLInputElement;
            input.value = 'wrapped';
            const inner = keyEvent(input, { key: 'w', keyCode: 87 });
            handlers['keyup']({ detail: inner });

            expect(cb).toHaveBeenCalledWith('wrapped', expect.anything(), 87, false, false, false, false);
        });

        it('reads the html area body when the child is an svy-extra-htmlarea', () => {
            const cb = vi.fn();
            service.addKeyListener('k1', cb);
            const child = document.createElement('div');
            child.classList.add('svy-extra-htmlarea');
            const { component, handlers } = createComponent('k1', child);
            service.componentCreated(component);

            // event.target is the html area container that holds the editor iframe
            const iframe = document.createElement('iframe');
            child.appendChild(iframe);
            document.body.appendChild(child);
            iframe.contentWindow!.document.body.innerHTML = '<p>hi</p>';

            const event = new KeyboardEvent('keyup', { key: 'i' });
            Object.defineProperty(event, 'target', { value: child });
            handlers['keyup'](event);

            expect(cb).toHaveBeenCalledWith('<p>hi</p>', expect.anything(), expect.anything(), false, false, false, false);
            child.remove();
        });

        describe('regexPattern', () => {
            it('strips matching characters and does not fire when something was replaced', () => {
                const cb = vi.fn();
                service.addKeyListener('k1', cb, false, undefined, '[0-9]', '');
                const { component, handlers, child } = createComponent('k1');
                service.componentCreated(component);

                const input = child as HTMLInputElement;
                input.value = 'ab1';
                handlers['keyup'](keyEvent(input, { key: '1' }));

                expect(input.value).toBe('ab');
                expect(cb).not.toHaveBeenCalled();
            });

            it('fires when nothing matched the pattern', () => {
                const cb = vi.fn();
                service.addKeyListener('k1', cb, false, undefined, '[0-9]', '');
                const { component, handlers, child } = createComponent('k1');
                service.componentCreated(component);

                const input = child as HTMLInputElement;
                input.value = 'abc';
                handlers['keyup'](keyEvent(input, { key: 'c' }));

                expect(input.value).toBe('abc');
                expect(cb).toHaveBeenCalledTimes(1);
            });

            it('ignores events without a key', () => {
                const cb = vi.fn();
                service.addKeyListener('k1', cb, false, undefined, '[0-9]', '');
                const { component, handlers, child } = createComponent('k1');
                service.componentCreated(component);

                handlers['keyup'](keyEvent(child as HTMLInputElement, {}));
                expect(cb).not.toHaveBeenCalled();
            });
        });

        describe('delay', () => {
            it('debounces: only the last keyup within the delay fires', () => {
                vi.useFakeTimers();
                const cb = vi.fn();
                service.addKeyListener('k1', cb, false, 200);
                const { component, handlers, child } = createComponent('k1');
                service.componentCreated(component);

                const input = child as HTMLInputElement;
                input.value = 'a';
                handlers['keyup'](keyEvent(input, { key: 'a' }));
                vi.advanceTimersByTime(100);
                input.value = 'ab';
                handlers['keyup'](keyEvent(input, { key: 'b' }));

                expect(cb).not.toHaveBeenCalled();
                vi.advanceTimersByTime(200);
                expect(cb).toHaveBeenCalledTimes(1);
                expect(cb.mock.calls[0][0]).toBe('ab');
            });
        });
    });
});
