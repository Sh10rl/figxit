function _figxit_accept_tab
    _figxit_visible; or return 1
    _figxit_state
    test "$_figxit_cursor$_figxit_sep$_figxit_buffer" = "$_figxit_last"; or return 1
    set _figxit_id (math $_figxit_id + 1)
    _figxit_send "a$_figxit_sep$_figxit_id$_figxit_sep"A
    _figxit_wait 4000; or return 1
    set -l count $_figxit_reply[2]
    set -l text $_figxit_reply[3]
    test "$count" -ge 0 2>/dev/null; or return 1
    set -l keep (math $_figxit_cursor - $count)
    commandline -r -- (string sub -l $keep -- $_figxit_buffer)$text(string sub -s (math $_figxit_cursor + 1) -- $_figxit_buffer)
    commandline -C (math $keep + (string length -- "$text"))
    return 0
end

function _figxit_run
    for step in $argv
        if contains -- $step $_figxit_functions
            commandline -f $step
        else
            eval $step
        end
    end
end

function _figxit_pass
    set -l name _figxit_orig_(string escape --style=var -- $argv[1])
    eval _figxit_run $$name
end

function _figxit_tab
    if _figxit_accept_tab
        _figxit_hook
    else
        _figxit_pass $argv[1]
    end
end

# A plain-terminal probe may have read this key before fish did. Look up its
# current binding, including user changes made since Figxit was loaded.
function _figxit_replay
    for key in $argv
        set -l binding (bind --silent --user --preset -M $fish_bind_mode $key)[-1]
        test -n "$binding"; or continue
        eval (string replace 'bind ' 'set argv ' -- $binding)
        argparse -s preset M/mode= m/sets-mode= -- $argv; or return
        _figxit_run $argv[2..]
        if set -q _flag_sets_mode
            set -g fish_bind_mode $_flag_sets_mode
        end
        return
    end
end

function _figxit_recalled
    _figxit_state
    set _figxit_last "$_figxit_cursor$_figxit_sep$_figxit_buffer"
    set _figxit_painted $_figxit_cursor
    _figxit_send N
end

function _figxit_move
    if _figxit_visible
        _figxit_send "K$_figxit_sep$argv[2]"
    else
        _figxit_pass $argv[1]
        _figxit_recalled
    end
end

function _figxit_esc
    if _figxit_visible
        _figxit_send "K$_figxit_sep"esc
    else
        _figxit_pass $argv[1]
        _figxit_hook
    end
end
