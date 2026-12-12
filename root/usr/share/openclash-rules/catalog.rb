# frozen_string_literal: true

require 'ipaddr'
require 'json'
require_relative 'preview'

module OpenClashRules
  module Catalog
    module_function

    LIMIT = 1_048_576
    ITEMS = JSON.parse(File.read(File.join(__dir__, 'catalog.json'))).freeze

    def network(value)
      ip, bits, extra = value.split('/', -1)
      raise Invalid if extra || !bits&.match?(/\A[1-9]\d{0,2}\z/) || ip.include?('%')

      addr = IPAddr.new(ip)
      raise Invalid unless addr.mask(bits.to_i) == addr

      "#{addr.ipv4? ? 'IP-CIDR' : 'IP-CIDR6'},#{addr}/#{bits},no-resolve"
    end

    def normalize(rule)
      type, value, flag, extra = rule.split(',', -1)
      raise Invalid if extra

      if %w[DOMAIN DOMAIN-SUFFIX].include?(type) && flag.nil?
        "#{type},#{OpenClashRules.domain(value, 'source')}"
      elsif %w[IP-CIDR IP-CIDR6].include?(type) && [nil, 'no-resolve'].include?(flag)
        cidr = network(value)
        raise Invalid unless cidr.start_with?("#{type},")

        cidr
      else
        raise Invalid
      end
    end

    def parse(source)
      data = source.fetch('data')
      raise Invalid unless data.is_a?(String) && data.valid_encoding? && data.bytesize <= LIMIT

      kind = source.fetch('format')
      rules = case kind
              when 'classical'
                docs = Psych.parse_stream(data).children
                raise Invalid unless docs.size == 1

                body = OpenClashRules.decode(docs.first.root)
                raise Invalid unless body.keys == ['payload'] && body['payload'].is_a?(Array)

                body['payload'].map { |r| normalize(r) }
              when 'voice'
                JSON.parse(data).fetch('prefixes').map do |entry|
                  cidr = network(entry.fetch('ipv4Prefix'))
                  raise Invalid unless cidr.start_with?('IP-CIDR,')

                  cidr
                end
              when 'domain', 'community', 'ip'
                data.each_line.filter_map do |line|
                  clean = line.partition('#').first.strip
                  next if clean.empty?
                  next network(clean) if kind == 'ip'

                  host, *tags = clean.split
                  if kind == 'community'
                    raise Invalid unless tags.all? { |t| t.start_with?('@') }
                    next if tags.include?('@ads') || source.fetch('exclude', []).include?(host)
                  elsif !tags.empty?
                    raise Invalid
                  end
                  suffix = kind == 'community' || host.start_with?('+.')
                  normalize("#{suffix ? 'DOMAIN-SUFFIX' : 'DOMAIN'},#{host.delete_prefix('+.')}")
                end
              else
                raise Invalid
              end
      raise Invalid if rules.empty? || rules.size > 20_000

      rules.uniq
    rescue StandardError
      raise Invalid, 'invalid source'
    end

    def merge(sources, local: [], previous: [])
      origins = {}
      add = lambda do |id, rules|
        rules.each { |rule| (origins[rule] ||= []) << id }
      end
      add.call('local', local.map { |r| normalize(r) }.uniq)
      ids = {}
      sources.each do |source|
        id = source.fetch('id')
        raise Invalid if id == 'local' || ids.key?(id)

        ids[id] = true
        add.call(id, parse(source))
      end
      rules = origins.keys
      { 'rules' => rules, 'origins' => origins, 'added' => rules - previous,
        'removed' => previous - rules }
    rescue StandardError
      raise Invalid, 'invalid source'
    end
  end
end

if $PROGRAM_NAME == __FILE__
  begin
    abort 'usage: catalog.rb merge' unless ARGV == ['merge']
    input = JSON.parse($stdin.read(4 * OpenClashRules::Catalog::LIMIT + 1))
    puts JSON.generate(OpenClashRules::Catalog.merge(input.fetch('sources'),
      local: input.fetch('local', []), previous: input.fetch('previous', [])))
  rescue StandardError
    warn 'invalid source'
    exit 2
  end
end
